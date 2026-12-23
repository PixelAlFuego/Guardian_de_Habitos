// Rutina de inicio del día: hora de cierre → audio de ayer → grabar audio de hoy.
import { CONFIG, dayKeyNow, timeOnLogicalDay } from '../common/state.js';
import { saveAudio, getPreviousAudio, pruneOld } from '../common/audio-db.js';

const $ = (id) => document.getElementById(id);
const todayKey = dayKeyNow();

let closingTime = CONFIG.defaultClosing;
let recordedBlob = null;
let mediaRecorder = null;
let chunks = [];

function goToStep(n) {
  document.querySelectorAll('.step').forEach((s) => s.classList.remove('active'));
  $(`step-${n}`).classList.add('active');
  $('progress').textContent = `Paso ${n} de 3`;
}

// ---- Paso 1: hora de cierre ----
$('btn-step-1').addEventListener('click', () => {
  const value = $('closing-time').value;
  if (!value) {
    $('error-1').textContent = 'Elige una hora válida.';
    return;
  }
  if (timeOnLogicalDay(todayKey, value) <= Date.now()) {
    $('error-1').textContent = 'Esa hora ya pasó. Elige una hora más adelante en el día.';
    return;
  }
  closingTime = value;
  $('error-1').textContent = '';
  goToStep(2);
  loadYesterdayAudio();
});

// ---- Paso 2: audio de ayer ----
async function loadYesterdayAudio() {
  const btn = $('btn-step-2');
  try {
    const rec = await getPreviousAudio(todayKey);
    if (rec) {
      $('yesterday-info').textContent = 'Este es el audio que grabaste en tu rutina anterior:';
      const audio = $('yesterday-audio');
      audio.src = URL.createObjectURL(rec.blob);
      audio.style.display = '';
      $('yesterday-hint').textContent = 'Escúchalo completo antes de continuar (o continúa cuando estés listo).';
      audio.addEventListener('ended', () => { btn.disabled = false; }, { once: true });
      // No obligar si el audio falla o el usuario ya lo escuchó: se habilita a los 5 s.
      setTimeout(() => { btn.disabled = false; }, 5000);
    } else {
      $('yesterday-info').textContent = 'No hay ningún audio anterior guardado. ¡Hoy grabarás el primero!';
      btn.disabled = false;
    }
  } catch (e) {
    $('yesterday-info').textContent = 'No se pudo cargar el audio anterior.';
    btn.disabled = false;
  }
}

$('btn-step-2').addEventListener('click', () => goToStep(3));

// ---- Paso 3: grabar audio de hoy ----
$('btn-record').addEventListener('click', async () => {
  $('error-3').textContent = '';
  try {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    chunks = [];
    mediaRecorder = new MediaRecorder(stream);
    mediaRecorder.ondataavailable = (e) => { if (e.data.size) chunks.push(e.data); };
    mediaRecorder.onstop = () => {
      stream.getTracks().forEach((t) => t.stop());
      recordedBlob = new Blob(chunks, { type: mediaRecorder.mimeType || 'audio/webm' });
      const audio = $('today-audio');
      audio.src = URL.createObjectURL(recordedBlob);
      audio.style.display = '';
      $('rec-status').textContent = 'Grabación lista. Escúchala y re-graba si quieres.';
      $('btn-record').textContent = '🎙️ Grabar de nuevo';
      $('btn-finish').disabled = false;
    };
    mediaRecorder.start();
    $('rec-status').textContent = 'Grabando…';
    $('btn-record').style.display = 'none';
    $('btn-stop').style.display = '';
    $('btn-finish').disabled = true;
  } catch (e) {
    $('error-3').textContent =
      'No se pudo acceder al micrófono. Haz clic en el icono 🎙️/🔒 de la barra de direcciones y permite el micrófono para esta extensión, luego intenta de nuevo.';
  }
});

$('btn-stop').addEventListener('click', () => {
  if (mediaRecorder && mediaRecorder.state !== 'inactive') mediaRecorder.stop();
  $('btn-stop').style.display = 'none';
  $('btn-record').style.display = '';
});

$('btn-finish').addEventListener('click', async () => {
  if (!recordedBlob) return;
  $('btn-finish').disabled = true;
  $('error-3').textContent = '';
  try {
    await saveAudio(todayKey, recordedBlob);
    await pruneOld(3);
    const res = await chrome.runtime.sendMessage({ type: 'ONBOARDING_COMPLETE', closingTime });
    if (!res || !res.ok) throw new Error((res && res.error) || 'sin respuesta');
    // El service worker redirige esta pestaña a Google Calendar.
  } catch (e) {
    $('error-3').textContent = 'Ocurrió un error al guardar. Intenta de nuevo. (' + e.message + ')';
    $('btn-finish').disabled = false;
  }
});

// Si el usuario ya completó la rutina (p. ej. recarga esta página), salir a Calendar.
chrome.runtime.sendMessage({ type: 'GET_STATE' }).then((st) => {
  if (st && st.mode !== 'onboarding') location.href = CONFIG.calendarUrl;
});
