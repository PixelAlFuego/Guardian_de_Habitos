// Música de fondo para los audios de la colección:
//  - 'generated': melodía suave creada al momento con Web Audio (0 bytes).
//  - 'file:<nombre>': una canción de la carpeta que eligió el usuario. Solo se
//    guarda el acceso a la carpeta, nunca una copia de las canciones.
// Solo suena una música a la vez por página.

import { getMusicDirHandle, setMusicDirHandle, clearMusicDir, normalizeMusic } from './audio-db.js';

const GENERATED_VOLUME = 0.1;
const FILE_VOLUME = 0.15;
const AUDIO_EXT = /\.(mp3|m4a|aac|ogg|oga|opus|wav|webm|flac)$/i;
const MAX_FILES = 200;

let current = null; // controlador de la música que suena ahora en esta página

function stopCurrent() {
  if (current) current.stop(0.3);
  current = null;
}

// ---- Melodía generada ----

// Progresión C – G – Am – F, un acorde cada 4 s, con un arpegio muy suave.
const CHORDS = [
  [261.63, 329.63, 392.0],  // Do
  [196.0, 246.94, 293.66],  // Sol
  [220.0, 261.63, 329.63],  // La menor
  [174.61, 220.0, 261.63]   // Fa
];
const BAR_SECS = 4;

export function startGeneratedMusic({ volume = GENERATED_VOLUME } = {}) {
  const Ctx = window.AudioContext || window.webkitAudioContext;
  if (!Ctx) return null;
  stopCurrent();

  const ctx = new Ctx();
  const master = ctx.createGain();
  const filter = ctx.createBiquadFilter();
  filter.type = 'lowpass';
  filter.frequency.value = 1400;
  master.gain.value = 0;
  master.connect(filter);
  filter.connect(ctx.destination);
  master.gain.setTargetAtTime(volume, ctx.currentTime, 0.8); // entrada suave

  let bar = 0;
  let nextTime = ctx.currentTime + 0.1;
  let timer = null;
  let stopped = false;

  function note(freq, t, dur, type, peak) {
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = type;
    osc.frequency.value = freq;
    gain.gain.setValueAtTime(0, t);
    gain.gain.linearRampToValueAtTime(peak, t + Math.min(0.8, dur * 0.3));
    gain.gain.linearRampToValueAtTime(0, t + dur);
    osc.connect(gain);
    gain.connect(master);
    osc.start(t);
    osc.stop(t + dur + 0.05);
    osc.onended = () => { osc.disconnect(); gain.disconnect(); };
  }

  function scheduleBar() {
    const chord = CHORDS[bar % CHORDS.length];
    const t0 = nextTime;
    chord.forEach((f) => note(f, t0, BAR_SECS + 0.6, 'triangle', 0.18)); // colchón
    note(chord[0] / 2, t0, BAR_SECS, 'sine', 0.22);                       // bajo
    const arp = [chord[0] * 2, chord[1] * 2, chord[2] * 2, chord[1] * 2];
    const step = BAR_SECS / 8;
    for (let i = 0; i < 8; i++) note(arp[i % 4], t0 + i * step, step * 0.9, 'sine', 0.05);
    bar += 1;
    nextTime += BAR_SECS;
  }

  // Programa con un compás de antelación; un temporizador cada 2 s, no por
  // fotograma. Mientras el contexto está en pausa, currentTime no avanza y no
  // se programa nada.
  function loop() {
    if (stopped) return;
    while (nextTime < ctx.currentTime + BAR_SECS) scheduleBar();
    timer = setTimeout(loop, (BAR_SECS * 1000) / 2);
  }
  loop();
  if (ctx.state === 'suspended') ctx.resume().catch(() => {});

  const ctrl = {
    kind: 'generated',
    get stopped() { return stopped; },
    pause() { if (!stopped) ctx.suspend().catch(() => {}); },
    resume() { if (!stopped) ctx.resume().catch(() => {}); },
    stop(fadeSecs = 1.5) {
      if (stopped) return;
      stopped = true;
      clearTimeout(timer);
      if (current === ctrl) current = null;
      const close = () => { master.disconnect(); ctx.close().catch(() => {}); };
      if (ctx.state !== 'running' || fadeSecs <= 0) { close(); return; }
      master.gain.cancelScheduledValues(ctx.currentTime);
      master.gain.setTargetAtTime(0, ctx.currentTime, fadeSecs / 4);
      setTimeout(close, fadeSecs * 1000);
    }
  };
  current = ctrl;
  return ctrl;
}

// ---- Carpeta de música del usuario ----

export function supportsMusicFolder() {
  return typeof window.showDirectoryPicker === 'function';
}

// Abre el selector de carpetas (requiere un clic del usuario).
export async function pickMusicFolder() {
  const handle = await window.showDirectoryPicker({ id: 'gh-music', mode: 'read' });
  await setMusicDirHandle(handle);
  return handle;
}

export async function forgetMusicFolder() {
  await clearMusicDir();
}

// status: 'none' (sin carpeta) | 'needs-permission' | 'missing' (ya no existe) | 'ok'
async function getDir({ request = false } = {}) {
  let handle = null;
  try { handle = await getMusicDirHandle(); } catch (_) { /* sin base de datos */ }
  if (!handle) return { status: 'none', handle: null };
  let perm = 'denied';
  try {
    perm = await handle.queryPermission({ mode: 'read' });
    // requestPermission solo funciona dentro de un clic del usuario.
    if (perm === 'prompt' && request) perm = await handle.requestPermission({ mode: 'read' });
  } catch (_) { /* permiso no disponible */ }
  if (perm !== 'granted') return { status: 'needs-permission', handle };
  return { status: 'ok', handle };
}

// Nombre de la carpeta y canciones disponibles (solo el primer nivel).
export async function getMusicFolderInfo({ request = false } = {}) {
  const dir = await getDir({ request });
  const name = dir.handle ? dir.handle.name : '';
  if (dir.status !== 'ok') return { status: dir.status, name, files: [] };
  const files = [];
  try {
    for await (const entry of dir.handle.values()) {
      if (entry.kind === 'file' && AUDIO_EXT.test(entry.name)) files.push(entry.name);
      if (files.length >= MAX_FILES) break;
    }
  } catch (_) {
    return { status: 'missing', name, files: [] };
  }
  files.sort((a, b) => a.localeCompare(b, 'es'));
  return { status: 'ok', name, files };
}

// Pide permiso de lectura si hace falta (llamar dentro de un clic).
export async function ensureMusicPermission() {
  const dir = await getDir({ request: true });
  return dir.status === 'ok';
}

function fadeVolume(el, to, ms, done) {
  const from = el.volume;
  const steps = Math.max(1, Math.round(ms / 50));
  let i = 0;
  const id = setInterval(() => {
    i += 1;
    el.volume = Math.min(1, Math.max(0, from + ((to - from) * i) / steps));
    if (i >= steps) {
      clearInterval(id);
      if (done) done();
    }
  }, 50);
  return id;
}

export async function startFileMusic(fileName, { volume = FILE_VOLUME, request = false } = {}) {
  const dir = await getDir({ request });
  if (dir.status !== 'ok') throw new Error('carpeta no disponible');
  const fileHandle = await dir.handle.getFileHandle(fileName);
  const file = await fileHandle.getFile();
  stopCurrent();

  const url = URL.createObjectURL(file);
  const el = new Audio(url);
  el.loop = true;
  el.volume = 0;
  let stopped = false;
  let fadeId = null;

  const release = () => {
    clearInterval(fadeId);
    el.pause();
    el.removeAttribute('src');
    try { el.load(); } catch (_) { /* nada */ }
    URL.revokeObjectURL(url);
  };

  try {
    await el.play();
  } catch (e) {
    release();
    throw e;
  }
  fadeId = fadeVolume(el, volume, 1000);

  const ctrl = {
    kind: 'file',
    get stopped() { return stopped; },
    pause() { if (!stopped) el.pause(); },
    resume() { if (!stopped) el.play().catch(() => {}); },
    stop(fadeSecs = 1.5) {
      if (stopped) return;
      stopped = true;
      if (current === ctrl) current = null;
      clearInterval(fadeId);
      if (fadeSecs <= 0 || el.paused) { release(); return; }
      fadeId = fadeVolume(el, 0, fadeSecs * 1000, release);
    }
  };
  current = ctrl;
  return ctrl;
}

// ---- Sincronizar música con la voz ----

// Hace que la música acompañe a un <audio> de voz: arranca/reanuda con play,
// se pausa con pause y se desvanece al terminar. Si la canción elegida no está
// disponible (carpeta movida, sin permiso), usa la melodía generada.
// Devuelve una función que lo desconecta todo.
export function attachMusic(voiceEl, music) {
  const mode = normalizeMusic(music);
  if (mode === 'none') return () => {};

  const ac = new AbortController();
  const opts = { signal: ac.signal };
  let ctrl = null;
  let starting = false;
  let disposed = false;

  async function begin() {
    if (ctrl && !ctrl.stopped) { ctrl.resume(); return; }
    if (starting) return;
    starting = true;
    let c = null;
    if (mode.startsWith('file:')) {
      // Solo se puede pedir permiso de la carpeta justo después de un clic.
      const request = !!(navigator.userActivation && navigator.userActivation.isActive);
      try { c = await startFileMusic(mode.slice(5), { request }); } catch (_) { c = null; }
    }
    if (!c && !disposed) c = startGeneratedMusic();
    starting = false;
    if (!c) return;
    if (disposed) { c.stop(0); return; }
    ctrl = c;
    if (voiceEl.paused) ctrl.pause(); // la voz se pausó mientras arrancaba
  }

  voiceEl.addEventListener('play', begin, opts);
  voiceEl.addEventListener('pause', () => {
    // Al terminar, el navegador dispara "pause" y luego "ended": ese caso lo
    // maneja "ended" con un desvanecido.
    if (ctrl && !voiceEl.ended) ctrl.pause();
  }, opts);
  voiceEl.addEventListener('ended', () => {
    if (ctrl) ctrl.stop(2);
    ctrl = null;
  }, opts);
  if (!voiceEl.paused) begin();

  return function dispose() {
    if (disposed) return;
    disposed = true;
    ac.abort();
    if (ctrl) ctrl.stop(0.3);
    ctrl = null;
  };
}

export function musicLabel(music) {
  const mode = normalizeMusic(music);
  if (mode === 'generated') return 'Melodía de la extensión';
  if (mode.startsWith('file:')) return mode.slice(5);
  return 'Sin música';
}
