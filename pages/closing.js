// Pantalla de cierre del día: reproduce el mensaje de hoy (con su música de
// fondo si viene de la colección) y, al terminar (o tras un tope de 2
// minutos), pide al service worker que active el bloqueo nocturno y cierre
// todas las ventanas.
import { CONFIG, dayKeyNow } from '../common/state.js';
import { getAudio } from '../common/audio-db.js';
import { setBlobSource, releaseAudio } from '../common/media.js';
import { attachMusic } from '../common/music.js';

const $ = (id) => document.getElementById(id);
let finished = false;
let interval = null;
let disposeMusic = () => {};

async function done() {
  if (finished) return;
  finished = true;
  clearInterval(interval);
  disposeMusic();
  releaseAudio($('morning-audio'));
  try {
    await chrome.runtime.sendMessage({ type: 'CLOSING_DONE' });
  } catch (_) { /* las ventanas se cierran antes de recibir respuesta */ }
}

async function main() {
  const rec = await getAudio(dayKeyNow()).catch(() => null);

  if (rec) {
    const audio = $('morning-audio');
    setBlobSource(audio, rec.blob);
    disposeMusic = attachMusic(audio, rec.music);
    audio.hidden = false;
    if (rec.title) $('closing-info').textContent = `Tu mensaje de hoy: “${rec.title}”`;
    audio.addEventListener('ended', done, { once: true });
    // El autoplay puede estar bloqueado hasta que haya interacción.
    audio.play().catch(() => {
      $('closing-info').textContent = 'Pulsa ▶️ para escuchar tu mensaje de hoy.';
    });
  } else {
    $('closing-info').textContent = 'No hay audio grabado hoy. El navegador se cerrará en unos segundos.';
  }

  // Tope de seguridad: pase lo que pase, el cierre llega.
  const maxMs = rec ? CONFIG.closingAudioMaxMs : 10000;
  const deadline = Date.now() + maxMs;
  const countdownEl = $('closing-countdown');
  let lastText = '';
  interval = setInterval(() => {
    const secs = Math.max(0, Math.ceil((deadline - Date.now()) / 1000));
    const text = `Cierre automático en ${secs} s como máximo.`;
    if (text !== lastText) { countdownEl.textContent = text; lastText = text; }
    if (secs <= 0) done();
  }, 500);
}

window.addEventListener('pagehide', () => {
  clearInterval(interval);
  disposeMusic();
  releaseAudio($('morning-audio'));
});

main();
