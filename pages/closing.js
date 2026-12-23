// Pantalla de cierre del día: reproduce el audio grabado en la mañana y,
// al terminar (o tras un tope de 2 minutos), pide al service worker que
// active el bloqueo nocturno y cierre todas las ventanas.
import { CONFIG, dayKeyNow } from '../common/state.js';
import { getAudio } from '../common/audio-db.js';

const $ = (id) => document.getElementById(id);
let finished = false;

async function done() {
  if (finished) return;
  finished = true;
  await chrome.runtime.sendMessage({ type: 'CLOSING_DONE' });
}

async function main() {
  const rec = await getAudio(dayKeyNow()).catch(() => null);

  if (rec) {
    const audio = $('morning-audio');
    audio.src = URL.createObjectURL(rec.blob);
    audio.style.display = '';
    audio.addEventListener('ended', done);
    // El autoplay puede estar bloqueado hasta que haya interacción: si en 3 s
    // no empezó, mostramos el aviso para que el usuario pulse play.
    audio.play().catch(() => {
      $('closing-info').textContent = 'Pulsa ▶️ para escuchar tus objetivos de esta mañana.';
    });
  } else {
    $('closing-info').textContent = 'No hay audio grabado hoy. El navegador se cerrará en unos segundos.';
  }

  // Tope de seguridad: pase lo que pase, el cierre llega.
  const maxMs = rec ? CONFIG.closingAudioMaxMs : 10000;
  const deadline = Date.now() + maxMs;
  const countdownEl = $('closing-countdown');
  const interval = setInterval(() => {
    const secs = Math.max(0, Math.ceil((deadline - Date.now()) / 1000));
    countdownEl.textContent = `Cierre automático en ${secs} s como máximo.`;
    if (secs <= 0) {
      clearInterval(interval);
      done();
    }
  }, 500);
}

main();
