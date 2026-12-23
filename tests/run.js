// Pruebas de la extensión en Chrome headless (micrófono simulado).
const results = [];
let suite = '';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function check(name, cond, detail = '') {
  results.push({ suite, name, ok: !!cond, detail: String(detail) });
}

async function waitFor(fn, timeout = 6000, step = 50) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeout) {
    try { const v = await fn(); if (v) return v; } catch (_) { /* reintentar */ }
    await sleep(step);
  }
  return null;
}

async function runSuite(name, fn) {
  suite = name;
  try { await fn(); } catch (e) { check('la suite no lanza excepciones', false, e && (e.stack || e)); }
}

function makeWav(seconds = 0.6, freq = 440) {
  const rate = 8000;
  const n = Math.floor(rate * seconds);
  const buf = new ArrayBuffer(44 + n * 2);
  const v = new DataView(buf);
  const w = (o, s) => [...s].forEach((c, i) => v.setUint8(o + i, c.charCodeAt(0)));
  w(0, 'RIFF'); v.setUint32(4, 36 + n * 2, true); w(8, 'WAVE'); w(12, 'fmt ');
  v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
  v.setUint32(24, rate, true); v.setUint32(28, rate * 2, true); v.setUint16(32, 2, true);
  v.setUint16(34, 16, true); w(36, 'data'); v.setUint32(40, n * 2, true);
  for (let i = 0; i < n; i++) v.setInt16(44 + i * 2, Math.sin((2 * Math.PI * freq * i) / rate) * 3000, true);
  return new Blob([buf], { type: 'audio/wav' });
}

function setChrome(mock) {
  Object.defineProperty(window, 'chrome', { value: mock, configurable: true, writable: true });
}

const clone = (x) => (x === undefined ? undefined : JSON.parse(JSON.stringify(x)));

// ---- Fechas relativas al día lógico real ----
const { dayKeyNow, CONFIG } = await import('/ext/common/state.js');
const TODAY = dayKeyNow();
function dayMinus(k) {
  const [y, m, d] = TODAY.split('-').map(Number);
  const dt = new Date(y, m - 1, d - k);
  const p = (n) => String(n).padStart(2, '0');
  return `${dt.getFullYear()}-${p(dt.getMonth() + 1)}-${p(dt.getDate())}`;
}

let db; // módulo audio-db
let recordedBlob = null;

// =====================================================================
await runSuite('estado', async () => {
  const store = {};
  setChrome({
    storage: {
      local: {
        get: async (k) => { await sleep(Math.random() * 15); return { [k]: clone(store[k]) }; },
        set: async (o) => { await sleep(Math.random() * 15); Object.assign(store, clone(o)); }
      }
    }
  });
  const { setState, getState } = await import('/ext/common/state.js');
  await Promise.all(Array.from({ length: 10 }, (_, i) => setState({ ['k' + i]: i })));
  const st = await getState();
  const missing = Array.from({ length: 10 }, (_, i) => 'k' + i).filter((k) => st[k] === undefined);
  check('10 escrituras simultáneas no se pisan', missing.length === 0, 'perdidas: ' + missing.join(','));
});

// =====================================================================
await runSuite('audio-db', async () => {
  const DB_NAME = 'guardian-habitos-audio';
  await new Promise((res) => { const r = indexedDB.deleteDatabase(DB_NAME); r.onsuccess = r.onerror = r.onblocked = () => res(); });
  // Base v1 como la de la versión 1.0.1, con 5 audios diarios.
  await new Promise((res, rej) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => req.result.createObjectStore('audios', { keyPath: 'dayKey' });
    req.onsuccess = () => {
      const d = req.result;
      const tx = d.transaction('audios', 'readwrite');
      for (let k = 6; k >= 2; k--) tx.objectStore('audios').put({ dayKey: dayMinus(k), blob: makeWav(0.6, 300 + k * 50), savedAt: Date.now() });
      tx.oncomplete = () => { d.close(); res(); };
      tx.onerror = () => rej(tx.error);
    };
    req.onerror = () => rej(req.error);
  });

  db = await import('/ext/common/audio-db.js');
  const recent = await db.listRecentAudios(dayMinus(1), 3);
  check('migración v1→v2 conserva los audios diarios', recent.length === 3, recent.length);
  check('recientes ordenados del más nuevo al más viejo',
    recent.map((r) => r.dayKey).join() === [dayMinus(2), dayMinus(3), dayMinus(4)].join(), recent.map((r) => r.dayKey).join());

  const info = await new Promise((res) => {
    const r = indexedDB.open(DB_NAME);
    r.onsuccess = () => { const d = r.result; const o = { v: d.version, stores: [...d.objectStoreNames] }; d.close(); res(o); };
  });
  check('esquema v2 con library y kv', info.v === 2 && info.stores.includes('library') && info.stores.includes('kv'), JSON.stringify(info));

  const prev = await db.getPreviousAudio(dayMinus(4));
  check('getPreviousAudio devuelve el día anterior más cercano', prev && prev.dayKey === dayMinus(5), prev && prev.dayKey);
  check('getPreviousAudio sin anteriores devuelve null', (await db.getPreviousAudio(dayMinus(6))) === null);

  const a = await db.addToLibrary({ blob: makeWav(0.6), title: '  Hola   mundo  ', tag: 'Motivacional', music: 'generated', sourceDayKey: dayMinus(3), durationSec: 0.6 });
  const b = await db.addToLibrary({ blob: makeWav(0.6, 600), title: 'Segundo', tag: '', music: 'bogus', sourceDayKey: dayMinus(4) });
  check('el título se limpia de espacios', a.title === 'Hola mundo', a.title);
  check('música inválida se guarda como "none"', b.music === 'none', b.music);
  const lib = await db.listLibrary();
  check('la colección lista 2 audios', lib.length === 2, lib.length);

  await db.saveAudio(dayMinus(1), makeWav(0.6, 700), { durationSec: 0.6 });
  await db.pruneOld(3);
  const all = await db.listRecentAudios(null, 10);
  check('pruneOld deja solo los 3 audios diarios más recientes',
    all.map((r) => r.dayKey).join() === [dayMinus(1), dayMinus(2), dayMinus(3)].join(), all.map((r) => r.dayKey).join());
  check('pruneOld no toca la colección', (await db.listLibrary()).length === 2);

  const up = await db.updateLibraryItem(b.id, { title: 'x'.repeat(200), music: 'file:cancion.mp3', tag: 'Recuerdo' });
  check('updateLibraryItem recorta el título a 80', up.title.length === 80, up.title.length);
  check('updateLibraryItem guarda música de archivo y etiqueta', up.music === 'file:cancion.mp3' && up.tag === 'Recuerdo', up.music + ' ' + up.tag);
  const got = await db.getLibraryItem(a.id);
  check('el audio guardado se recupera intacto', got && got.blob.size === a.blob.size, got && got.blob.size);

  await db.deleteLibraryItem(b.id);
  check('deleteLibraryItem borra el audio', (await db.listLibrary()).length === 1);

  await db.saveAudio(dayMinus(9), makeWav(0.3), { title: 'Reusado', music: 'generated', fromLibraryId: a.id });
  const r = await db.getAudio(dayMinus(9));
  check('saveAudio guarda título/música/origen', r.title === 'Reusado' && r.music === 'generated' && r.fromLibraryId === a.id, JSON.stringify({ t: r.title, m: r.music, f: r.fromLibraryId }));
  await db.pruneOld(3);

  await db.setMusicDirHandle('prueba');
  const h1 = await db.getMusicDirHandle();
  await db.clearMusicDir();
  const h2 = await db.getMusicDirHandle();
  check('kv guarda y borra la carpeta de música', h1 === 'prueba' && h2 === undefined, `${h1} / ${h2}`);
});

// =====================================================================
await runSuite('media', async () => {
  const media = await import('/ext/common/media.js');
  const streams = [];
  const realGUM = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
  let gumDelay = 0;
  navigator.mediaDevices.getUserMedia = async (c) => {
    if (gumDelay) await sleep(gumDelay);
    const s = await realGUM(c);
    streams.push(s);
    return s;
  };
  const allEnded = (list) => list.every((s) => s.getTracks().every((t) => t.readyState === 'ended'));

  // URLs temporales
  const revoked = [];
  const realRevoke = URL.revokeObjectURL;
  URL.revokeObjectURL = (u) => { revoked.push(u); realRevoke.call(URL, u); };
  const audio = document.createElement('audio');
  const u1 = media.setBlobSource(audio, makeWav(0.2));
  const u2 = media.setBlobSource(audio, makeWav(0.2));
  check('setBlobSource libera la URL anterior', revoked.includes(u1) && !revoked.includes(u2));
  media.releaseAudio(audio);
  check('releaseAudio libera la URL actual y quita src', revoked.includes(u2) && !audio.hasAttribute('src'));
  URL.revokeObjectURL = realRevoke;

  // Grabación normal
  let stopped = null;
  let errors = 0;
  let rec = media.createRecorder({ onStop: (b, ms) => { stopped = { b, ms }; }, onError: () => { errors++; } });
  const p1 = rec.start();
  const p2 = rec.start(); // doble clic
  const [ok1, ok2] = await Promise.all([p1, p2]);
  check('start() funciona y el doble inicio se ignora', ok1 === true && ok2 === false && streams.length === 1, `${ok1} ${ok2} streams=${streams.length}`);
  await sleep(1300);
  rec.stop();
  await waitFor(() => stopped, 3000);
  check('stop() entrega el audio', stopped && stopped.b.size > 0, stopped && stopped.b.size);
  check('stop() apaga el micrófono', allEnded(streams));
  check('isRecording vuelve a false', rec.isRecording === false);
  recordedBlob = stopped && stopped.b;
  const dur = recordedBlob ? await media.getBlobDuration(recordedBlob) : 0;
  check('getBlobDuration calcula la duración de un webm grabado', dur > 0.8 && dur < 3, dur);

  // Cancelar
  stopped = null;
  await rec.start();
  await sleep(300);
  rec.cancel();
  await sleep(300);
  check('cancel() apaga el micrófono y no entrega audio', allEnded(streams) && stopped === null);

  // Cancelar mientras se pide permiso
  gumDelay = 400;
  const pending = rec.start();
  rec.cancel();
  const r3 = await pending;
  await sleep(100);
  gumDelay = 0;
  check('cancelar mientras se pide el micrófono lo apaga igual', r3 === false && allEnded(streams) && !rec.isRecording, `r=${r3}`);

  // Falla el constructor de MediaRecorder
  const RealMR = window.MediaRecorder;
  window.MediaRecorder = class { constructor() { throw new Error('boom'); } static isTypeSupported() { return true; } };
  const before = errors;
  const r4 = await rec.start();
  window.MediaRecorder = RealMR;
  check('si MediaRecorder falla, el micrófono se apaga y se avisa', r4 === false && errors === before + 1 && allEnded(streams) && !rec.isRecording);

  // Tope de duración
  stopped = null;
  const rec2 = media.createRecorder({ maxMs: 1200, onStop: (b, ms) => { stopped = { b, ms }; } });
  await rec2.start();
  await waitFor(() => stopped, 4000);
  check('la grabación se detiene sola al llegar al máximo', stopped && stopped.ms >= 1100 && stopped.ms < 2500 && allEnded(streams), stopped && stopped.ms);

  // Salir de la página mientras graba
  stopped = null;
  await rec2.start();
  await sleep(300);
  window.dispatchEvent(new Event('pagehide'));
  await sleep(300);
  check('al salir de la página se apaga el micrófono', allEnded(streams) && !rec2.isRecording);
  navigator.mediaDevices.getUserMedia = realGUM;
});

// =====================================================================
await runSuite('música', async () => {
  const music = await import('/ext/common/music.js');
  const RealAC = window.AudioContext;
  const contexts = [];
  window.AudioContext = class extends RealAC { constructor(...a) { super(...a); contexts.push(this); } };

  const c1 = music.startGeneratedMusic();
  await sleep(500);
  check('la melodía generada suena', contexts.length === 1 && contexts[0].state === 'running', contexts[0] && contexts[0].state);
  const c2 = music.startGeneratedMusic();
  await sleep(600);
  check('solo una música a la vez (la anterior se cierra)', c1.stopped && contexts[0].state === 'closed', contexts[0].state);
  c2.stop(0.3);
  await sleep(700);
  check('stop() cierra el AudioContext (sin fugas)', contexts[1].state === 'closed', contexts[1].state);

  if (recordedBlob) {
    const voice = document.createElement('audio');
    voice.src = URL.createObjectURL(recordedBlob);
    const n0 = contexts.length;
    const dispose = music.attachMusic(voice, 'generated');
    await voice.play();
    await waitFor(() => contexts.length === n0 + 1, 2000);
    check('attachMusic arranca la música con la voz', contexts.length === n0 + 1);
    await waitFor(() => voice.ended, 5000);
    await sleep(2600);
    check('al terminar la voz, la música se desvanece y se cierra', contexts[n0].state === 'closed', contexts[n0] && contexts[n0].state);
    dispose();
    voice.currentTime = 0;
    await voice.play();
    await sleep(400);
    voice.pause();
    check('tras dispose() no se crea más música', contexts.length === n0 + 1, contexts.length - n0);

    const voice2 = document.createElement('audio');
    voice2.src = voice.src;
    const n1 = contexts.length;
    const dispose2 = music.attachMusic(voice2, 'file:no-existe.mp3');
    await voice2.play();
    await waitFor(() => contexts.length === n1 + 1, 2000);
    check('si la canción no está disponible usa la melodía generada', contexts.length === n1 + 1);
    voice2.pause();
    dispose2();

    const voice3 = document.createElement('audio');
    voice3.src = voice.src;
    const n2 = contexts.length;
    const dispose3 = music.attachMusic(voice3, 'none');
    await voice3.play();
    await sleep(400);
    voice3.pause();
    dispose3();
    check('"Sin música" no crea música', contexts.length === n2);
    URL.revokeObjectURL(voice.src);
  } else {
    check('hay grabación para probar attachMusic', false, 'la suite media no produjo audio');
  }
  await sleep(500);
  check('todas las músicas quedaron cerradas', contexts.every((c) => c.state === 'closed'), contexts.map((c) => c.state).join());
  window.AudioContext = RealAC;
});

// =====================================================================
function loadFrame(src) {
  return new Promise((res) => {
    const f = document.createElement('iframe');
    f.style.width = '900px';
    f.style.height = '700px';
    f.onload = () => res(f);
    f.src = src;
    document.getElementById('frames').append(f);
  });
}

await runSuite('overlay', async () => {
  const f = await loadFrame('/tests/overlay-host.html?state=' + encodeURIComponent(JSON.stringify({ mode: 'free' })));
  const w = f.contentWindow;
  const doc = f.contentDocument;
  doc.documentElement.style.overflow = 'scroll'; // estilo propio de la página
  const inject = () => new Promise((res) => {
    const s = doc.createElement('script');
    s.src = '/ext/content/overlay.js?' + Math.random();
    s.onload = res;
    doc.head.append(s);
  });
  const hosts = () => doc.querySelectorAll('gh-overlay-root');
  const host = () => hosts()[0];
  const visible = () => host() && host().style.getPropertyValue('display') === 'block';
  const wheelBlocked = () => {
    const e = new w.WheelEvent('wheel', { bubbles: true, cancelable: true, deltaY: 100 });
    doc.body.dispatchEvent(e);
    return e.defaultPrevented;
  };
  const keyBlocked = () => {
    const e = new w.KeyboardEvent('keydown', { bubbles: true, cancelable: true, key: 'ArrowDown' });
    doc.body.dispatchEvent(e);
    return e.defaultPrevented;
  };
  const setState = (st) => w.chrome.storage.local.set({ state: st });

  await inject();
  await sleep(100);
  check('sin bloqueo no se crea la pantalla', hosts().length === 0);
  check('sin bloqueo la rueda del ratón NO se intercepta (scroll fluido)', !wheelBlocked());

  await setState({ mode: 'free', restUntil: Date.now() + 2600 });
  await waitFor(visible, 2000);
  check('descanso: la pantalla aparece', visible());
  check('descanso: rueda y teclado bloqueados', wheelBlocked() && keyBlocked());
  check('descanso: scroll de la página bloqueado', doc.documentElement.style.getPropertyValue('overflow') === 'hidden');
  const cd = host().shadowRoot.querySelector('.countdown');
  check('descanso: cuenta regresiva correcta', /^00:0[23]$/.test(cd.textContent), cd.textContent);
  let mutations = 0;
  const mo = new w.MutationObserver((list) => { mutations += list.length; });
  mo.observe(cd, { childList: true, characterData: true, subtree: true });
  await sleep(1500);
  mo.disconnect();
  check('la cuenta regresiva escribe ~1 vez por segundo (antes 4)', mutations >= 1 && mutations <= 3, mutations);

  await waitFor(() => !visible(), 3500);
  check('al terminar el descanso la pantalla se oculta sola', !visible());
  check('al ocultarse se restaura el overflow propio de la página', doc.documentElement.style.getPropertyValue('overflow') === 'scroll', doc.documentElement.style.getPropertyValue('overflow'));
  check('al ocultarse ya no se intercepta la rueda', !wheelBlocked() && !keyBlocked());

  await setState({ mode: 'onboarding', restUntil: 0 });
  await waitFor(visible, 2000);
  const btn = host().shadowRoot.querySelector('.btn');
  check('rutina: muestra el botón', !btn.hidden && /rutina/i.test(btn.textContent), btn.textContent);
  btn.click();
  await sleep(50);
  check('rutina: el botón pide abrir la página de bloqueo', w.__sent.some((m) => m.type === 'OPEN_LOCK_PAGE'));

  await inject(); // simula recargar la extensión con la pestaña abierta
  await waitFor(visible, 2000);
  check('reinyectar deja una sola pantalla', hosts().length === 1, hosts().length);
  check('reinyectar deja un solo listener de storage', w.__listeners.length === 1, w.__listeners.length);

  doc.dispatchEvent(new w.CustomEvent('gh-overlay-takeover'));
  await sleep(50);
  check('una instancia nueva puede desmontar a la anterior', hosts().length === 0 && w.__listeners.length === 0);
  check('al desmontarse devuelve el scroll', doc.documentElement.style.getPropertyValue('overflow') === 'scroll');

  await inject();
  await waitFor(visible, 2000);
  w.chrome.runtime.id = undefined; // extensión recargada: contexto huérfano
  doc.dispatchEvent(new w.Event('visibilitychange'));
  await sleep(50);
  check('un script huérfano se desactiva solo', hosts().length === 0 && w.__listeners.length === 0 && !wheelBlocked());
  w.chrome.runtime.id = 'test-extension';

  await w.chrome.storage.local.set({ settings: { productiveSites: ['127.0.0.1'] } });
  await inject();
  await setState({ mode: 'free', restUntil: Date.now() + 5000 });
  await sleep(300);
  check('sitios productivos no se tapan en el descanso', !visible());
  await setState({ mode: 'free', restUntil: 0 });
  check('sin errores en la página', w.__errors.length === 0, w.__errors.join(' | '));
  f.remove();
});

// =====================================================================
await runSuite('rutina (onboarding)', async () => {
  const libBefore = (await db.listLibrary()).length;
  const f = await loadFrame('/ext/pages/onboarding.html?mock=1&state=' + encodeURIComponent(JSON.stringify({ mode: 'onboarding' })));
  const w = f.contentWindow;
  const $ = (id) => w.document.getElementById(id);

  $('closing-time').value = '04:59';
  $('btn-step-1').click();
  check('paso 1 → paso 2', $('step-2').classList.contains('active'));
  await waitFor(() => !$('yesterday-audio').hidden, 4000);
  check('paso 2 muestra el audio de ayer', !$('yesterday-audio').hidden && $('yesterday-audio').src.startsWith('blob:'));
  const recentItems = await waitFor(() => $('recent-list').querySelectorAll('li').length, 3000);
  check('paso 2 muestra los otros audios recientes (temporales)', !$('recent-box').hidden && recentItems === 2, recentItems);

  const starBtn = $('yesterday-save').querySelector('button');
  check('aparece "⭐ Guardar en mi colección"', starBtn && starBtn.textContent.includes('Guardar en mi colección'));
  starBtn.click();
  const titleIn = await waitFor(() => $('yesterday-save').querySelector('input[type=text]'), 3000);
  titleIn.value = 'Mi prueba';
  const sel = $('yesterday-save').querySelector('select');
  check('la música por defecto es la melodía de la extensión', sel && sel.value === 'generated', sel && sel.value);
  $('yesterday-save').querySelector('.gh-edit .row button').click();
  const saved = await waitFor(() => $('yesterday-save').querySelector('.ok'), 5000);
  check('guardar en la colección confirma', saved && saved.textContent.includes('Mi prueba'), saved && saved.textContent);
  check('el audio quedó en la colección', (await db.listLibrary()).length === libBefore + 1);

  $('library-box-2').open = true;
  const libItems = await waitFor(() => $('library-list-2').querySelectorAll('li').length, 3000);
  check('paso 2: se puede abrir la colección', libItems === libBefore + 1, libItems);

  await waitFor(() => !$('btn-step-2').disabled, 7000);
  $('btn-step-2').click();
  check('paso 2 → paso 3', $('step-3').classList.contains('active'));
  check('al pasar al paso 3 se libera el audio de ayer', !$('yesterday-audio').hasAttribute('src'));

  // Doble clic en Grabar: un solo micrófono.
  $('btn-record').click();
  $('btn-record').click();
  await waitFor(() => !$('btn-stop').hidden, 4000);
  check('doble clic en Grabar abre un solo micrófono', w.__streams.length === 1, w.__streams.length);
  await sleep(1300);
  check('se muestra el contador de grabación', /Grabando… 0:0[12]/.test($('rec-status').textContent), $('rec-status').textContent);
  $('btn-stop').click();
  await waitFor(() => !$('today-audio').hidden && !$('btn-finish').disabled, 4000);
  check('al detener aparece la grabación y se habilita Terminar', !$('today-audio').hidden && !$('btn-finish').disabled);
  check('al detener se apaga el micrófono', w.__streams.every((s) => s.getTracks().every((t) => t.readyState === 'ended')));

  $('library-box-3').open = true;
  const reuseBtn = await waitFor(() => [...$('library-list-3').querySelectorAll('button')].find((b) => b.textContent.includes('Usar como mensaje')), 3000);
  reuseBtn.click();
  check('elegir de la colección reemplaza la grabación', $('chosen-info').textContent.includes('Mi prueba') && $('today-audio').hidden && !$('today-audio').hasAttribute('src'), $('chosen-info').textContent);
  check('Terminar sigue habilitado', !$('btn-finish').disabled);

  $('btn-finish').click();
  await waitFor(() => w.__sent.some((m) => m.type === 'ONBOARDING_COMPLETE'), 4000);
  check('Terminar envía ONBOARDING_COMPLETE con la hora', w.__sent.some((m) => m.type === 'ONBOARDING_COMPLETE' && m.closingTime === '04:59'));
  const today = await db.getAudio(TODAY);
  check('el mensaje de hoy es el audio reutilizado (con su música)', today && today.fromLibraryId != null && today.music === 'generated' && today.title === 'Mi prueba', today && JSON.stringify({ f: today.fromLibraryId, m: today.music, t: today.title }));
  const daily = await db.listRecentAudios(null, 10);
  check('quedan como máximo 3 audios diarios', daily.length <= 3, daily.map((r) => r.dayKey).join());
  check('sin errores en la página', w.__errors.length === 0, w.__errors.join(' | '));
  f.remove();
});

// =====================================================================
await runSuite('cierre', async () => {
  const f = await loadFrame('/ext/pages/closing.html?mock=1&state=' + encodeURIComponent(JSON.stringify({ mode: 'closing' })));
  const w = f.contentWindow;
  const done = await waitFor(() => w.__sent.some((m) => m.type === 'CLOSING_DONE'), 8000);
  check('reproduce el mensaje y al terminar pide el cierre', !!done);
  check('muestra el título del mensaje', w.document.getElementById('closing-info').textContent.includes('Mi prueba'), w.document.getElementById('closing-info').textContent);
  check('libera el audio al terminar', !w.document.getElementById('morning-audio').hasAttribute('src'));
  const t = w.document.getElementById('closing-countdown').textContent;
  await sleep(1200);
  check('el reloj de cierre se detiene tras terminar', w.document.getElementById('closing-countdown').textContent === t);
  check('sin errores en la página', w.__errors.length === 0, w.__errors.join(' | '));
  f.remove();
});

// =====================================================================
await runSuite('mi colección', async () => {
  const f = await loadFrame('/ext/pages/library.html?mock=1');
  const w = f.contentWindow;
  const $ = (id) => w.document.getElementById(id);
  const count = (await db.listLibrary()).length;
  const items = () => [...$('library-list').querySelectorAll('li.gh-item')];
  await waitFor(() => items().length === count, 3000);
  check('lista todos los audios de la colección', items().length === count, items().length + '/' + count);
  await waitFor(() => $('storage-info').textContent, 3000);
  check('muestra el espacio usado', /audio/.test($('storage-info').textContent), $('storage-info').textContent);
  check('muestra el estado de la carpeta de música', $('music-status').textContent && $('music-status').textContent !== 'Cargando…', $('music-status').textContent);

  const revoked = [];
  const realRevoke = w.URL.revokeObjectURL;
  w.URL.revokeObjectURL = (u) => { revoked.push(u); realRevoke.call(w.URL, u); };
  const playBtns = () => items().map((li) => li.querySelector('button[data-action=play]'));
  playBtns()[0].click();
  await sleep(300);
  const player = $('library-list').querySelector('.gh-player audio');
  const firstSrc = player.src;
  check('▶️ reproduce en el reproductor compartido', firstSrc.startsWith('blob:'));
  playBtns()[items().length - 1].click();
  await sleep(300);
  check('cambiar de audio libera la URL anterior', revoked.includes(firstSrc));
  player.pause();

  items()[0].querySelector('button[data-action=edit]').click();
  const tIn = await waitFor(() => items()[0].querySelector('input[type=text]'), 2000);
  tIn.value = 'Renombrado';
  items()[0].querySelector('button[data-action=save-edit]').click();
  await waitFor(() => items()[0] && items()[0].querySelector('.gh-item-title') && items()[0].querySelector('.gh-item-title').textContent === 'Renombrado', 3000);
  check('renombrar actualiza la lista', items()[0].querySelector('.gh-item-title').textContent === 'Renombrado');
  check('renombrar actualiza la base de datos', (await db.listLibrary()).some((it) => it.title === 'Renombrado'));

  w.confirm = () => true;
  items()[items().length - 1].querySelector('button[data-action=delete]').click();
  await waitFor(() => items().length === count - 1, 3000);
  check('borrar quita el audio', items().length === count - 1 && (await db.listLibrary()).length === count - 1);
  const clicks = [];
  $('library-list').addEventListener('click', () => clicks.push(1));
  check('sin errores en la página', w.__errors.length === 0, w.__errors.join(' | '));
  f.remove();
});

// =====================================================================
await runSuite('popup', async () => {
  const f = await loadFrame('/ext/pages/popup.html?mock=1&state=' + encodeURIComponent(JSON.stringify({ mode: 'free', cycleEndsAt: Date.now() + 61000 })));
  const w = f.contentWindow;
  await waitFor(() => w.document.getElementById('countdown').textContent !== '--:--', 2000);
  check('muestra la cuenta regresiva', /^0[01]:\d\d$/.test(w.document.getElementById('countdown').textContent), w.document.getElementById('countdown').textContent);
  w.document.getElementById('btn-library').click();
  await sleep(100);
  check('el botón "Mi colección" abre la página', w.__tabsCreated.some((t) => t.url.endsWith('pages/library.html')));
  check('sin errores en la página', w.__errors.length === 0, w.__errors.join(' | '));
  f.remove();
});

// =====================================================================
await runSuite('cuestionario', async () => {
  const f = await loadFrame('/ext/pages/questionnaire.html?mock=1&state=' + encodeURIComponent(JSON.stringify({ mode: 'night-locked', qStep: 0 })));
  const w = f.contentWindow;
  const c = w.document.getElementById('step-container');
  await waitFor(() => c.querySelector('.quote'), 2000);
  c.querySelector('textarea').value = c.querySelector('.quote').textContent;
  const btn = c.querySelector('button');
  btn.click();
  btn.click(); // doble clic
  await waitFor(() => c.querySelector('.big-countdown'), 2000);
  await sleep(300);
  check('doble clic avanza un solo paso', w.__mockData.state.qStep === 1, w.__mockData.state.qStep);
  check('no se duplica la pantalla', c.querySelectorAll('.big-countdown').length === 1 && c.querySelectorAll('h2').length === 1);
  check('sin errores en la página', w.__errors.length === 0, w.__errors.join(' | '));
  f.remove();
});

// =====================================================================
await runSuite('service worker', async () => {
  const evt = () => {
    const ls = [];
    return { addListener: (fn) => ls.push(fn), removeListener: (fn) => { const i = ls.indexOf(fn); if (i >= 0) ls.splice(i, 1); }, fire: (...a) => ls.map((fn) => fn(...a)) };
  };
  const bg = { alarms: new Map(), texts: [], colors: [], updates: [], created: [], executed: [], store: {} };
  const onChanged = evt();
  setChrome({
    runtime: { id: 'bg', getURL: (p) => 'chrome-extension://test/' + p, onInstalled: evt(), onStartup: evt(), onMessage: evt() },
    storage: {
      local: {
        get: async (keys) => {
          const out = {};
          (Array.isArray(keys) ? keys : [keys]).forEach((k) => { if (k in bg.store) out[k] = clone(bg.store[k]); });
          return out;
        },
        set: async (o) => {
          const changes = {};
          for (const [k, v] of Object.entries(o)) { changes[k] = { oldValue: bg.store[k], newValue: clone(v) }; bg.store[k] = clone(v); }
          onChanged.fire(changes, 'local');
        }
      },
      onChanged
    },
    alarms: {
      create: (name, info) => { bg.alarms.set(name, info); },
      clear: async (n) => bg.alarms.delete(n),
      clearAll: async () => { bg.alarms.clear(); return true; },
      onAlarm: evt()
    },
    action: {
      setBadgeText: async ({ text }) => { bg.texts.push(text); },
      setBadgeBackgroundColor: async ({ color }) => { bg.colors.push(color); }
    },
    tabs: {
      query: async () => [{ id: 11, url: 'https://a.com' }, { id: 12, url: 'https://b.com', discarded: true }],
      update: async (id, o) => { bg.updates.push([id, o.url]); return {}; },
      create: async (o) => { bg.created.push(o.url); return { id: 99 }; },
      get: async (id) => ({ id, active: true, windowId: 1, url: 'https://www.youtube.com/watch' }),
      onCreated: evt(), onUpdated: evt(), onRemoved: evt(), onActivated: evt()
    },
    windows: { getAll: async () => [], remove: async () => {}, getLastFocused: async () => ({ id: 1, focused: true }), onFocusChanged: evt(), WINDOW_ID_NONE: -1 },
    scripting: { executeScript: async (o) => { bg.executed.push(o.target.tabId); return []; } }
  });
  const ch = window.chrome;
  const send = (msg, sender = {}) => new Promise((res) => ch.runtime.onMessage.fire(msg, sender, res));

  await import('/ext/background.js');
  ch.runtime.onInstalled.fire({ reason: 'install' });
  ch.runtime.onStartup.fire(); // llegan juntos: init debe correr una vez
  // De 22:32 a 5:00 (cierre por defecto 22:30 + 2 min) una instalación nueva entra en bloqueo nocturno.
  const nowD = new Date();
  const mins = nowD.getHours() * 60 + nowD.getMinutes();
  const isNight = nowD.getHours() < 5 || mins >= 22 * 60 + 32;
  const expMode = isNight ? 'night-locked' : 'onboarding';
  const expPage = isNight ? 'questionnaire' : 'onboarding';
  await waitFor(() => bg.store.state && bg.store.state.mode === expMode && bg.created.length, 3000);
  await sleep(300);
  check(`instalación (${isNight ? 'de noche' : 'de día'}): modo ${expMode} y su página abierta (una vez)`, bg.store.state.mode === expMode && bg.created.filter((u) => u.includes(expPage)).length === 1, bg.created.join());
  check('reinyecta solo en pestañas no suspendidas', bg.executed.join() === '11', bg.executed.join());
  check('en la rutina no hay latido ni ciclo', !bg.alarms.has('badge-tick') && !bg.alarms.has('rest-start') && bg.alarms.has('day-reset'), [...bg.alarms.keys()].join());

  bg.texts.length = 0;
  await sleep(2500);
  check('sin cuenta regresiva no se actualiza el icono cada segundo', bg.texts.length === 0, bg.texts.length);

  ch.tabs.onCreated.fire({ id: 5, pendingUrl: 'https://x.com' });
  ch.tabs.onUpdated.fire(5, { status: 'loading', url: 'https://x.com' }, { id: 5, url: 'https://x.com' });
  await sleep(300);
  check('una pestaña nueva se redirige una sola vez', bg.updates.filter(([id]) => id === 5).length === 1, bg.updates.filter(([id]) => id === 5).length);
  ch.tabs.onUpdated.fire(5, { status: 'loading', url: 'chrome-extension://test/pages/onboarding.html' }, { id: 5 });
  ch.tabs.onUpdated.fire(5, { status: 'loading', url: 'https://y.com' }, { id: 5, url: 'https://y.com' });
  await sleep(300);
  check('una navegación posterior se vuelve a bloquear', bg.updates.filter(([id]) => id === 5).length === 2);

  const res = await send({ type: 'ONBOARDING_COMPLETE', closingTime: '04:59' }, { tab: { id: 7 } });
  const st = bg.store.state;
  check('fin de rutina: modo libre y ciclo nuevo', res.ok && st.mode === 'free' && st.cycleEndsAt > Date.now(), JSON.stringify(res));
  check('fin de rutina: alarmas de ciclo y latido', bg.alarms.has('rest-start') && bg.alarms.has('badge-tick') && Math.abs(bg.alarms.get('rest-start').when - st.cycleEndsAt) < 5);
  check('fin de rutina: abre Google Calendar', bg.updates.some(([id, u]) => id === 7 && u.includes('calendar.google.com')));

  bg.texts.length = 0;
  bg.colors.length = 0;
  await sleep(2300);
  check('con cuenta regresiva el icono se actualiza ~1 vez por segundo', bg.texts.length >= 2 && bg.texts.length <= 4 && bg.texts.every((t) => /^\d\d:\d\d$/.test(t)), bg.texts.join());
  check('el color del icono no se reenvía si no cambia', bg.colors.length === 0, bg.colors.length);

  // Empieza el descanso justo cuando el usuario mira YouTube: no se pierde.
  await Promise.all([...ch.alarms.onAlarm.fire({ name: 'rest-start' }), ...ch.tabs.onActivated.fire({ tabId: 3 })]);
  await sleep(200);
  check('el descanso no se pierde por escrituras simultáneas', bg.store.state.restUntil > Date.now() && bg.alarms.has('rest-end'), JSON.stringify(bg.store.state));

  // Reinicio del navegador a mitad de ciclo: se continúa.
  const ends = Date.now() + 600000;
  await ch.storage.local.set({ state: { ...bg.store.state, restUntil: 0, cycleEndsAt: ends } });
  await Promise.all(ch.runtime.onStartup.fire());
  await sleep(200);
  check('al reabrir el navegador se continúa el ciclo (no se reinicia)', bg.alarms.get('rest-start') && bg.alarms.get('rest-start').when === ends && bg.store.state.cycleEndsAt === ends);

  const restUntil = Date.now() + 120000;
  await ch.storage.local.set({ state: { ...bg.store.state, restUntil, cycleEndsAt: 0 } });
  await Promise.all(ch.runtime.onStartup.fire());
  await sleep(200);
  check('al reabrir en pleno descanso, el descanso continúa', bg.alarms.get('rest-end') && bg.alarms.get('rest-end').when === restUntil && bg.store.state.restUntil === restUntil);

  await ch.storage.local.set({ state: { ...bg.store.state, restUntil: 0, cycleEndsAt: ends } });
  await Promise.all(ch.alarms.onAlarm.fire({ name: 'closing-time' }));
  await sleep(100);
  check('hora de cierre: modo cierre, sin alarmas de ciclo', bg.store.state.mode === 'closing' && !bg.alarms.has('badge-tick') && !bg.alarms.has('rest-start') && !bg.alarms.has('rest-end'), [...bg.alarms.keys()].join());
  check('hora de cierre: abre la pantalla de cierre', bg.created.some((u) => u.includes('closing.html')));

  await send({ type: 'CLOSING_DONE' });
  bg.texts.length = 0;
  await sleep(2200);
  check('de noche el icono deja de actualizarse cada segundo', bg.store.state.mode === 'night-locked' && bg.texts.length <= 1, bg.texts.length);
});

// =====================================================================
await fetch('/report', {
  method: 'POST',
  body: JSON.stringify({ results, errors: window.__mainErrors })
});
