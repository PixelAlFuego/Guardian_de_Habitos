const { spawn } = require('child_process'); const fs = require('fs'); const path = require('path'); const http = require('http');
const EXT = path.resolve(process.argv[2]); const PROFILE = path.join(__dirname, '..', 'probe-profile'); const PORT = 9850;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const getJSON = (u) => new Promise((res, rej) => http.get(u, (r) => { let b=''; r.on('data', c => b += c); r.on('end', () => res(JSON.parse(b))); }).on('error', rej));
(async () => {
  fs.rmSync(PROFILE, { recursive: true, force: true });
  const b = spawn(process.argv[3], ['--headless=new','--no-first-run',`--user-data-dir=${PROFILE}`,`--remote-debugging-port=${PORT}`,`--load-extension=${EXT}`,`--disable-extensions-except=${EXT}`,'--disable-features=DisableLoadExtensionCommandLineSwitch','about:blank'], { stdio: 'ignore' });
  let sw; for (let i=0;i<40&&!sw;i++){ await sleep(500); try { sw = (await getJSON(`http://127.0.0.1:${PORT}/json/list`)).find(t => t.type==='service_worker' && t.url.endsWith('/background.js')); } catch(_){} }
  const ws = new WebSocket(sw.webSocketDebuggerUrl); let id=0; const pend=new Map(); const contexts=[];
  ws.onmessage = (e) => { const m = JSON.parse(e.data); if (m.method==='Runtime.executionContextCreated') contexts.push(m.params.context); if (m.id && pend.has(m.id)) { pend.get(m.id)(m); pend.delete(m.id);} };
  await new Promise(r => ws.onopen = r);
  const send = (method, params={}) => new Promise(res => { const i=++id; pend.set(i,res); ws.send(JSON.stringify({id:i,method,params})); });
  await send('Runtime.enable'); await sleep(500);
  console.log('contexts:', JSON.stringify(contexts.map(c => ({id:c.id, name:c.name, origin:c.origin, aux:c.auxData}))));
  for (const c of contexts) {
    const r = await send('Runtime.evaluate', { expression: 'chrome.management.getSelf().then(s => JSON.stringify({perms: s.permissions, enabled: s.enabled, installType: s.installType, disabledReason: s.disabledReason, v: s.version, keys: Object.keys(chrome).join()}))', awaitPromise: true, contextId: c.id, returnByValue: true });
    console.log(c.id, JSON.stringify(r.result.result && r.result.result.value || r.result));
  }
  b.kill(); setTimeout(() => process.exit(0), 300);
})();
