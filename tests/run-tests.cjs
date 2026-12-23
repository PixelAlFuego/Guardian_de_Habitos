// Servidor estático + Chrome headless. Sirve la extensión en /ext/ y las
// pruebas en /tests/, abre /tests/index.html y espera el informe por POST.
// Uso: node run-tests.cjs <carpeta-extensión> <ruta-chrome>
const http = require('http');
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');

const EXT = path.resolve(process.argv[2]);
const CHROME = process.argv[3];
const TESTS = __dirname;
const PROFILE = path.join(TESTS, '..', 'chrome-profile');
const TIMEOUT_MS = 180000;

const MIME = {
  '.js': 'text/javascript', '.mjs': 'text/javascript', '.html': 'text/html; charset=utf-8',
  '.css': 'text/css', '.png': 'image/png', '.json': 'application/json'
};

let chrome = null;
function finish(code, text) {
  console.log(text);
  if (chrome) { try { chrome.kill(); } catch (_) {} }
  setTimeout(() => process.exit(code), 300);
}

const server = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://x');
  if (req.method === 'POST' && url.pathname === '/report') {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      res.end('ok');
      const report = JSON.parse(body);
      const lines = report.results.map((r) => `${r.ok ? 'PASS' : 'FAIL'}  [${r.suite}] ${r.name}${r.ok ? '' : '  →  ' + r.detail}`);
      const failed = report.results.filter((r) => !r.ok).length;
      lines.push('', `${report.results.length - failed} correctas, ${failed} fallidas`);
      if (report.errors && report.errors.length) lines.push('Errores no capturados:', ...report.errors);
      finish(failed || (report.errors && report.errors.length) ? 1 : 0, lines.join('\n'));
    });
    return;
  }
  if (req.method === 'POST' && url.pathname === '/log') {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => { console.log('[log]', body); res.end('ok'); });
    return;
  }
  let file = null;
  if (url.pathname.startsWith('/ext/')) file = path.join(EXT, decodeURIComponent(url.pathname.slice(5)));
  else if (url.pathname.startsWith('/tests/')) file = path.join(TESTS, decodeURIComponent(url.pathname.slice(7)));
  if (!file || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
    res.statusCode = 404;
    res.end('not found');
    return;
  }
  let data = fs.readFileSync(file);
  const ext = path.extname(file);
  // ?mock=1 en una página de la extensión: inyecta el simulador de la API chrome
  // antes que cualquier otro script.
  if (ext === '.html' && url.searchParams.get('mock') === '1') {
    data = Buffer.from(String(data).replace('<head>', '<head><script src="/tests/chrome-mock.js"></script>'));
  }
  res.setHeader('Content-Type', MIME[ext] || 'application/octet-stream');
  res.setHeader('Cache-Control', 'no-store');
  res.end(data);
});

server.listen(0, '127.0.0.1', () => {
  const port = server.address().port;
  fs.rmSync(PROFILE, { recursive: true, force: true });
  chrome = spawn(CHROME, [
    '--headless=new', '--no-first-run', '--no-default-browser-check', '--disable-extensions',
    `--user-data-dir=${PROFILE}`, '--autoplay-policy=no-user-gesture-required',
    '--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', '--mute-audio',
    `http://127.0.0.1:${port}/tests/index.html`
  ], { stdio: 'ignore' });
  chrome.on('exit', (code) => { if (code) console.log('Chrome terminó con código', code); });
});

setTimeout(() => finish(2, 'TIMEOUT: las pruebas no terminaron a tiempo'), TIMEOUT_MS);
