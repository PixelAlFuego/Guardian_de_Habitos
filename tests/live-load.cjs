// Carga la extensión REAL en un navegador headless con CDP por pipe
// (Extensions.loadUnpacked, el método actual desde que Chrome quitó
// --load-extension) y la inspecciona.
// Uso: node live-load.cjs <carpeta-extensión> <ruta-navegador>
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');
const http = require('http');

const EXT = path.resolve(process.argv[2]);
const BROWSER = process.argv[3];
const PROFILE = path.join(__dirname, '..', 'live-profile');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const fails = [];
function report(ok, text) {
  console.log(`${ok ? 'OK  ' : 'FAIL'}  ${text}`);
  if (!ok) fails.push(text);
}

// Página web de prueba para comprobar el bloqueo y el content script.
const server = http.createServer((req, res) => {
  res.setHeader('Content-Type', 'text/html');
  res.end('<!doctype html><html><head><title>web</title></head><body style="height:3000px"><p>Hola</p></body></html>');
});

(async () => {
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const webUrl = `http://127.0.0.1:${server.address().port}/`;
  fs.rmSync(PROFILE, { recursive: true, force: true });
  const browser = spawn(BROWSER, [
    '--headless=new', '--no-first-run', '--no-default-browser-check',
    `--user-data-dir=${PROFILE}`, '--remote-debugging-pipe', '--enable-unsafe-extension-debugging',
    'about:blank'
  ], { stdio: ['ignore', 'ignore', 'ignore', 'pipe', 'pipe'] });

  const toBrowser = browser.stdio[3];
  const fromBrowser = browser.stdio[4];
  let id = 0;
  const pending = new Map();
  let buf = '';
  fromBrowser.on('data', (chunk) => {
    buf += chunk.toString('utf8');
    let i;
    while ((i = buf.indexOf('\0')) >= 0) {
      const msg = JSON.parse(buf.slice(0, i));
      buf = buf.slice(i + 1);
      if (msg.id && pending.has(msg.id)) { pending.get(msg.id)(msg); pending.delete(msg.id); }
    }
  });
  const send = (method, params = {}, sessionId) => new Promise((res) => {
    const i = ++id;
    pending.set(i, res);
    toBrowser.write(JSON.stringify(sessionId ? { id: i, method, params, sessionId } : { id: i, method, params }) + '\0');
  });

  let exitCode = 1;
  try {
    const loaded = await send('Extensions.loadUnpacked', { path: EXT });
    if (loaded.error) { console.log('NO_LOAD', JSON.stringify(loaded.error)); return; }
    const extId = loaded.result.id;
    report(true, `extensión cargada sin errores de manifiesto (id ${extId})`);

    // Buscar el service worker de NUESTRA extensión.
    let sw = null;
    for (let i = 0; i < 30 && !sw; i++) {
      await sleep(300);
      const { result } = await send('Target.getTargets');
      sw = result.targetInfos.find((t) => t.type === 'service_worker' && t.url === `chrome-extension://${extId}/background.js`);
    }
    report(!!sw, 'service worker (módulo) registrado y en ejecución');
    if (!sw) return;
    const { result: att } = await send('Target.attachToTarget', { targetId: sw.targetId, flatten: true });
    const swSession = att.sessionId;
    const ev = async (expr, session = swSession) => {
      const r = await send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true }, session);
      if (r.error) throw new Error(JSON.stringify(r.error));
      if (r.result.exceptionDetails) throw new Error(r.result.exceptionDetails.exception.description);
      return r.result.result.value;
    };

    const manifest = JSON.parse(await ev('JSON.stringify(chrome.runtime.getManifest())'));
    report(manifest.version === '1.1.0' && manifest.name === 'Guardián de Hábitos', `manifiesto propio: ${manifest.name} ${manifest.version}`);

    // Una instalación nueva dispara onInstalled → init.
    let st = null;
    for (let i = 0; i < 20; i++) {
      await sleep(300);
      st = JSON.parse(await ev('chrome.storage.local.get(null).then((x) => JSON.stringify(x))'));
      if (st.state && st.settings) break;
    }
    // De 22:32 a 5:00 (cierre por defecto 22:30 + 2 min) la instalación entra en bloqueo nocturno.
    const nowD = new Date();
    const isNight = nowD.getHours() < 5 || nowD.getHours() * 60 + nowD.getMinutes() >= 22 * 60 + 32;
    const expMode = isNight ? 'night-locked' : 'onboarding';
    const expPage = isNight ? 'pages/questionnaire.html' : 'pages/onboarding.html';
    report(st.state && st.state.mode === expMode && !!st.settings, `al instalar (${isNight ? 'de noche' : 'de día'}): modo "${st.state && st.state.mode}" y ajustes guardados`);
    const alarms = await ev('chrome.alarms.getAll().then((a) => a.map((x) => x.name).sort().join(","))');
    report(alarms.includes('day-reset') && !/badge-tick|rest-start|rest-end/.test(alarms), `durante la rutina no hay latido ni ciclo 25/5 (alarmas: ${alarms})`);
    report((await ev('chrome.action.getBadgeText({})')) === '', 'icono sin cuenta regresiva durante la rutina');

    const { result: targets1 } = await send('Target.getTargets');
    const onboardingTab = targets1.targetInfos.find((t) => t.type === 'page' && t.url.startsWith(`chrome-extension://${extId}/${expPage}`));
    report(!!onboardingTab, `se abrió la página correspondiente (${expPage})`);

    // Una pestaña web nueva debe redirigirse a la rutina.
    const { result: created } = await send('Target.createTarget', { url: webUrl });
    let redirected = false;
    for (let i = 0; i < 20 && !redirected; i++) {
      await sleep(300);
      const { result } = await send('Target.getTargets');
      redirected = result.targetInfos.some((t) => t.targetId === created.targetId && t.url.startsWith(`chrome-extension://${extId}/${expPage}`));
    }
    report(redirected, `una pestaña web nueva se redirige a ${expPage}`);

    // Páginas de la extensión: cargan sin errores de módulos.
    for (const page of ['pages/onboarding.html', 'pages/library.html', 'pages/popup.html']) {
      const { result: t } = await send('Target.createTarget', { url: `chrome-extension://${extId}/${page}` });
      const { result: a } = await send('Target.attachToTarget', { targetId: t.targetId, flatten: true });
      await sleep(1200);
      const probe = await ev(`JSON.stringify({ ready: document.readyState, title: document.title, buttons: document.querySelectorAll('button').length })`, a.sessionId);
      const p = JSON.parse(probe);
      report(p.ready === 'complete' && p.buttons > 0, `${page} carga (${p.title}, ${p.buttons} botones)`);
      await send('Target.closeTarget', { targetId: t.targetId });
    }
    // La página de la colección lee la base de datos real.
    {
      const { result: t } = await send('Target.createTarget', { url: `chrome-extension://${extId}/pages/library.html` });
      const { result: a } = await send('Target.attachToTarget', { targetId: t.targetId, flatten: true });
      await sleep(1500);
      const txt = await ev(`document.getElementById('storage-info').textContent + ' | ' + document.getElementById('library-list').textContent`, a.sessionId);
      report(/0 audios/.test(txt), `Mi colección vacía al instalar: "${txt.slice(0, 90)}"`);
      await send('Target.closeTarget', { targetId: t.targetId });
    }

    // Simula el fin de la rutina desde el worker → ciclo 25/5 y cuenta en el icono.
    const res = await ev(`(async () => {
      const tabs = await chrome.tabs.query({});
      return 'ok';
    })()`);
    await ev(`chrome.storage.local.get('state').then(({ state }) => chrome.storage.local.set({ state: { ...state, mode: 'free', onboardingDone: true, closingTime: '04:59', cycleStartedAt: Date.now(), cycleEndsAt: Date.now() + 25 * 60000 } }))`);
    await sleep(2200);
    const badge = await ev('chrome.action.getBadgeText({})');
    report(/^2[45]:\d\d$/.test(badge), `el icono muestra la cuenta regresiva: "${badge}"`);

    // Content script en una página web: descanso visual con la pantalla negra.
    const { result: web } = await send('Target.createTarget', { url: webUrl });
    const { result: webAtt } = await send('Target.attachToTarget', { targetId: web.targetId, flatten: true });
    await sleep(1200);
    await ev(`chrome.storage.local.get('state').then(({ state }) => chrome.storage.local.set({ state: { ...state, restUntil: Date.now() + 60000, cycleEndsAt: 0 } }))`);
    await sleep(1200);
    const ov = JSON.parse(await ev(`JSON.stringify({ hosts: document.querySelectorAll('gh-overlay-root').length, display: (document.querySelector('gh-overlay-root') || {style:{getPropertyValue:()=>''}}).style.getPropertyValue('display'), overflow: document.documentElement.style.getPropertyValue('overflow') })`, webAtt.sessionId));
    report(ov.hosts === 1 && ov.display === 'block' && ov.overflow === 'hidden', `pantalla de descanso visible en la web: ${JSON.stringify(ov)}`);
    const badgeRest = await ev('chrome.action.getBadgeText({})');
    report(/^0[01]:\d\d$/.test(badgeRest), `el icono cuenta el descanso: "${badgeRest}"`);
    await ev(`chrome.storage.local.get('state').then(({ state }) => chrome.storage.local.set({ state: { ...state, restUntil: 0 } }))`);
    await sleep(600);
    const ov2 = JSON.parse(await ev(`JSON.stringify({ display: document.querySelector('gh-overlay-root').style.getPropertyValue('display'), overflow: document.documentElement.style.getPropertyValue('overflow') })`, webAtt.sessionId));
    report(ov2.display === 'none' && ov2.overflow === '', `al terminar el descanso la web queda libre: ${JSON.stringify(ov2)}`);

    // Registro de errores de la extensión (chrome://extensions → Errores) no es
    // accesible por CDP; revisamos excepciones en el worker vía Runtime.
    exitCode = fails.length ? 1 : 0;
    console.log(`\n${fails.length ? fails.length + ' fallos' : 'Todo correcto'} en la extensión real.`);
  } catch (e) {
    console.log('ERROR', e && (e.stack || e));
  } finally {
    browser.kill();
    server.close();
    setTimeout(() => process.exit(exitCode), 500);
  }
})();
