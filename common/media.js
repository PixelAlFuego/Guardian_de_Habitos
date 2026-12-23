// Utilidades de audio para las páginas de la extensión (no content scripts):
// URLs temporales que siempre se liberan y una grabadora que siempre apaga
// el micrófono, pase lo que pase.

// ---- URLs temporales (URL.createObjectURL) ----

const objectUrls = new WeakMap();

// Asigna un Blob a un <audio> liberando la URL temporal anterior de ese mismo
// elemento. Sin esto, cada audio escuchado o regrabado queda en memoria hasta
// cerrar la pestaña.
export function setBlobSource(audioEl, blob) {
  const previous = objectUrls.get(audioEl);
  const url = URL.createObjectURL(blob);
  objectUrls.set(audioEl, url);
  audioEl.src = url;
  if (previous) URL.revokeObjectURL(previous);
  return url;
}

// Detiene el audio y libera su URL temporal.
export function releaseAudio(audioEl) {
  if (!audioEl) return;
  try { audioEl.pause(); } catch (_) { /* ya detenido */ }
  const url = objectUrls.get(audioEl);
  if (url) {
    URL.revokeObjectURL(url);
    objectUrls.delete(audioEl);
  }
  if (audioEl.hasAttribute('src')) {
    audioEl.removeAttribute('src');
    try { audioEl.load(); } catch (_) { /* nada que recargar */ }
  }
}

// Solo suena un audio a la vez en la página: al reproducir uno, se pausan los
// demás (evita voces y músicas superpuestas).
let exclusiveInstalled = false;
export function installExclusivePlayback() {
  if (exclusiveInstalled) return;
  exclusiveInstalled = true;
  document.addEventListener('play', (e) => {
    document.querySelectorAll('audio').forEach((a) => {
      if (a !== e.target && !a.paused) a.pause();
    });
  }, true);
}

// ---- Formato ----

export function formatClock(ms) {
  const total = Math.max(0, Math.round(ms / 1000));
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, '0')}`;
}

// Duración en segundos de un Blob de audio (0 si no se puede saber).
// Los .webm de MediaRecorder no traen duración en la cabecera (Chrome dice
// "Infinity"): se fuerza a calcularla saltando al final.
export function getBlobDuration(blob, timeoutMs = 4000) {
  return new Promise((resolve) => {
    const el = new Audio();
    const url = URL.createObjectURL(blob);
    let settled = false;
    const finish = (value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      el.onloadedmetadata = el.ondurationchange = el.onerror = null;
      el.removeAttribute('src');
      try { el.load(); } catch (_) { /* nada */ }
      URL.revokeObjectURL(url);
      resolve(Number.isFinite(value) && value > 0 ? value : 0);
    };
    const timer = setTimeout(() => finish(0), timeoutMs);
    el.preload = 'metadata';
    el.onloadedmetadata = () => {
      if (Number.isFinite(el.duration)) finish(el.duration);
      else el.currentTime = 1e7; // obliga a Chrome a calcular la duración real
    };
    el.ondurationchange = () => {
      if (Number.isFinite(el.duration) && el.duration > 0) finish(el.duration);
    };
    el.onerror = () => finish(0);
    el.src = url;
  });
}

// ---- Grabadora segura ----

function pickMimeType() {
  if (typeof MediaRecorder === 'undefined' || !MediaRecorder.isTypeSupported) return '';
  return ['audio/webm;codecs=opus', 'audio/webm', 'audio/ogg;codecs=opus']
    .find((t) => MediaRecorder.isTypeSupported(t)) || '';
}

// Devuelve { start, stop, cancel, isRecording }.
//  - start(): pide el micrófono y graba. Ignora llamadas mientras ya graba o
//    mientras espera el permiso (doble clic).
//  - stop(): termina y entrega el audio en onStop(blob, ms).
//  - cancel(): descarta la grabación.
// El micrófono se apaga SIEMPRE: al detener, al fallar el arranque, al
// cancelar, al llegar a maxMs y al cerrar o salir de la página.
export function createRecorder({ maxMs = 0, onTick, onStop, onError } = {}) {
  let session = null;

  function end(s) {
    clearInterval(s.tickTimer);
    clearTimeout(s.maxTimer);
    if (s.stream) {
      s.stream.getTracks().forEach((t) => t.stop());
      s.stream = null;
    }
    if (session === s) session = null;
  }

  async function start() {
    if (session) return false;
    const s = { cancelled: false, stream: null, recorder: null, chunks: [], startedAt: 0 };
    session = s;
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      s.stream = stream;
      if (s.cancelled || session !== s) { end(s); return false; } // cancelado mientras se pedía permiso

      const mimeType = pickMimeType();
      const recorder = mimeType ? new MediaRecorder(stream, { mimeType }) : new MediaRecorder(stream);
      s.recorder = recorder;
      recorder.ondataavailable = (e) => { if (e.data && e.data.size) s.chunks.push(e.data); };
      recorder.onstop = () => {
        const elapsed = Date.now() - s.startedAt;
        const type = recorder.mimeType || mimeType || 'audio/webm';
        end(s);
        if (!s.cancelled && s.chunks.length && onStop) onStop(new Blob(s.chunks, { type }), elapsed);
        s.chunks = [];
      };
      recorder.onerror = (e) => {
        s.cancelled = true;
        try { if (recorder.state !== 'inactive') recorder.stop(); } catch (_) { /* ya parado */ }
        end(s);
        if (onError) onError(e.error || e);
      };
      recorder.start();
      s.startedAt = Date.now();
      if (onTick) {
        onTick(0);
        s.tickTimer = setInterval(() => onTick(Date.now() - s.startedAt), 1000);
      }
      if (maxMs > 0) s.maxTimer = setTimeout(stop, maxMs);
      return true;
    } catch (err) {
      end(s);
      if (onError) onError(err);
      return false;
    }
  }

  function stop() {
    const s = session;
    if (!s) return;
    if (s.recorder && s.recorder.state !== 'inactive') s.recorder.stop(); // onstop libera todo
    else end(s);
  }

  function cancel() {
    const s = session;
    if (!s) return;
    s.cancelled = true;
    try { if (s.recorder && s.recorder.state !== 'inactive') s.recorder.stop(); } catch (_) { /* ya parado */ }
    end(s);
  }

  window.addEventListener('pagehide', cancel);

  return {
    start,
    stop,
    cancel,
    get isRecording() { return !!session; }
  };
}
