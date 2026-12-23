// Rutina de inicio del día: hora de cierre → audio de ayer (y colección) →
// mensaje de hoy (grabado nuevo o reutilizado de la colección).
import { CONFIG, dayKeyNow, timeOnLogicalDay } from '../common/state.js';
import { saveAudio, listRecentAudios, listLibrary, pruneOld } from '../common/audio-db.js';
import {
  setBlobSource, releaseAudio, createRecorder, formatClock, installExclusivePlayback
} from '../common/media.js';
import { attachMusic } from '../common/music.js';
import {
  renderLibraryList, renderSaveForm, renderRecentList, displayTitle
} from '../common/library-ui.js';

const $ = (id) => document.getElementById(id);
const todayKey = dayKeyNow();
installExclusivePlayback();

let closingTime = CONFIG.defaultClosing;
// Mensaje elegido para hoy:
//   { kind: 'recorded', blob, durationSec } | { kind: 'library', item }
let choice = null;
let step2Loaded = false;
let disposeYesterdayMusic = () => {};
const cleanups = []; // listas a desmontar al salir

function goToStep(n) {
  document.querySelectorAll('.step').forEach((s) => s.classList.remove('active'));
  $(`step-${n}`).classList.add('active');
  $('progress').textContent = `Paso ${n} de 3`;
}

// Las listas de la colección se crean solo al abrir su desplegable.
function lazyLibraryList(detailsId, containerId, options) {
  let api = null;
  $(detailsId).addEventListener('toggle', () => {
    if ($(detailsId).open && !api) {
      api = renderLibraryList($(containerId), options);
      cleanups.push(() => api.destroy());
    }
  });
  return {
    refresh() { if (api) api.refresh(); },
    clearSelection() { if (api) api.clearSelection(); },
    destroy() { if (api) api.destroy(); }
  };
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
  if (!step2Loaded) {
    step2Loaded = true;
    loadYesterdayAudio();
  }
});

// ---- Paso 2: audio de ayer + guardar en la colección ----
const libStep2 = lazyLibraryList('library-box-2', 'library-list-2', { mode: 'listen' });

async function loadYesterdayAudio() {
  const btn = $('btn-step-2');
  let recent = [];
  let saved = [];
  try {
    [recent, saved] = await Promise.all([
      listRecentAudios(todayKey, CONFIG.keepRecentAudios),
      listLibrary().catch(() => [])
    ]);
  } catch (e) {
    $('yesterday-info').textContent = 'No se pudo cargar el audio anterior.';
    btn.disabled = false;
    return;
  }

  const savedDays = new Set(saved.map((it) => it.sourceDayKey).filter(Boolean));
  const onSaved = (item) => {
    if (item.sourceDayKey) savedDays.add(item.sourceDayKey);
    libStep2.refresh();
    libStep3.refresh();
  };

  const [rec, ...older] = recent;
  if (rec) {
    $('yesterday-info').textContent = rec.title
      ? `Tu mensaje de la rutina anterior: “${rec.title}”`
      : 'Este es el audio que grabaste en tu rutina anterior:';
    const audio = $('yesterday-audio');
    setBlobSource(audio, rec.blob);
    disposeYesterdayMusic = attachMusic(audio, rec.music);
    audio.hidden = false;
    renderSaveForm($('yesterday-save'), {
      blob: rec.blob,
      sourceDayKey: rec.dayKey,
      durationSec: rec.durationSec,
      alreadySaved: rec.fromLibraryId != null || savedDays.has(rec.dayKey),
      onSaved
    });
    $('yesterday-hint').textContent = 'Escúchalo completo antes de continuar (o continúa cuando estés listo). Si no lo guardas, se borrará solo en unos días.';
    audio.addEventListener('ended', () => { btn.disabled = false; }, { once: true });
    // No obligar si el audio falla o el usuario ya lo escuchó: se habilita a los 5 s.
    setTimeout(() => { btn.disabled = false; }, 5000);
  } else {
    $('yesterday-info').textContent = 'No hay ningún audio anterior guardado. ¡Hoy grabarás el primero!';
    btn.disabled = false;
  }

  if (older.length) {
    $('recent-box').hidden = false;
    const recentList = renderRecentList($('recent-list'), older, { savedDayKeys: savedDays, onSaved });
    cleanups.push(() => recentList.destroy());
  }
}

$('btn-step-2').addEventListener('click', () => {
  // Al pasar al paso 3 se libera todo lo del paso 2 (audio, música, listas).
  disposeYesterdayMusic();
  releaseAudio($('yesterday-audio'));
  cleanups.splice(0).forEach((fn) => fn()); // audios recientes y colección del paso 2
  goToStep(3);
});

// ---- Paso 3: mensaje de hoy (grabar o reutilizar) ----
const libStep3 = lazyLibraryList('library-box-3', 'library-list-3', {
  mode: 'reuse',
  onReuse: chooseLibraryItem,
  emptyText: 'Aún no tienes audios guardados. En el paso 2 puedes guardar el de ayer con ⭐.'
});

const maxLabel = formatClock(CONFIG.maxRecordMs);
$('rec-status').textContent = `Máximo ${maxLabel} min.`;

function updateFinish() {
  $('btn-finish').disabled = !choice || recorder.isRecording;
}

function showRecordButton(text) {
  $('btn-record').textContent = text;
  $('btn-record').hidden = false;
  $('btn-record').disabled = false;
  $('btn-stop').hidden = true;
}

const recorder = createRecorder({
  maxMs: CONFIG.maxRecordMs,
  onTick: (ms) => {
    $('rec-status').textContent = `Grabando… ${formatClock(ms)} / ${maxLabel}`;
  },
  onStop: (blob, ms) => {
    choice = { kind: 'recorded', blob, durationSec: ms / 1000 };
    libStep3.clearSelection();
    const audio = $('today-audio');
    setBlobSource(audio, blob); // libera la grabación anterior
    audio.hidden = false;
    $('rec-status').textContent = ms >= CONFIG.maxRecordMs - 500
      ? `Se alcanzó el máximo de ${maxLabel} min. Escúchala y re-graba si quieres.`
      : 'Grabación lista. Escúchala y re-graba si quieres.';
    $('chosen-info').textContent = '✓ Usarás la grabación nueva.';
    showRecordButton('🎙️ Grabar de nuevo');
    updateFinish();
  },
  onError: () => {
    showRecordButton(choice ? '🎙️ Grabar de nuevo' : '🎙️ Grabar');
    $('rec-status').textContent = '';
    $('error-3').textContent =
      'No se pudo acceder al micrófono. Haz clic en el icono 🎙️/🔒 de la barra de direcciones y permite el micrófono para esta extensión, luego intenta de nuevo.';
    updateFinish();
  }
});

$('btn-record').addEventListener('click', async () => {
  $('error-3').textContent = '';
  $('btn-record').disabled = true; // evita un segundo clic mientras se pide el micrófono
  $('btn-finish').disabled = true;
  $('today-audio').pause();
  $('rec-status').textContent = 'Preparando el micrófono…';
  const started = await recorder.start();
  if (!started) { updateFinish(); return; } // onError ya avisó si hubo un fallo
  $('btn-record').hidden = true;
  $('btn-stop').hidden = false;
});

$('btn-stop').addEventListener('click', () => {
  $('btn-stop').hidden = true;
  $('rec-status').textContent = 'Procesando…';
  recorder.stop(); // onStop muestra la grabación
});

function chooseLibraryItem(item) {
  if (recorder.isRecording) recorder.cancel();
  choice = { kind: 'library', item };
  releaseAudio($('today-audio'));
  $('today-audio').hidden = true;
  showRecordButton('🎙️ Grabar uno nuevo');
  $('rec-status').textContent = '';
  $('error-3').textContent = '';
  $('chosen-info').textContent = `✓ Usarás “${displayTitle(item)}” de tu colección.`;
  updateFinish();
}

$('btn-finish').addEventListener('click', async () => {
  if (!choice || recorder.isRecording) return;
  $('btn-finish').disabled = true;
  $('error-3').textContent = '';
  try {
    if (choice.kind === 'recorded') {
      await saveAudio(todayKey, choice.blob, { durationSec: choice.durationSec });
    } else {
      const it = choice.item;
      await saveAudio(todayKey, it.blob, {
        title: displayTitle(it),
        music: it.music,
        fromLibraryId: it.id,
        durationSec: it.durationSec
      });
    }
    // Historial temporal: solo los últimos audios no guardados (margen de error).
    await pruneOld(CONFIG.keepRecentAudios);
    const res = await chrome.runtime.sendMessage({ type: 'ONBOARDING_COMPLETE', closingTime });
    if (!res || !res.ok) throw new Error((res && res.error) || 'sin respuesta');
    // El service worker redirige esta pestaña a Google Calendar.
  } catch (e) {
    $('error-3').textContent = 'Ocurrió un error al guardar. Intenta de nuevo. (' + e.message + ')';
    updateFinish();
  }
});

// Al salir de la página: micrófono apagado, audios y música liberados.
window.addEventListener('pagehide', () => {
  recorder.cancel();
  disposeYesterdayMusic();
  releaseAudio($('yesterday-audio'));
  releaseAudio($('today-audio'));
  cleanups.forEach((fn) => fn());
});

// Si el usuario ya completó la rutina (p. ej. recarga esta página), salir a Calendar.
chrome.runtime.sendMessage({ type: 'GET_STATE' }).then((st) => {
  if (st && st.mode !== 'onboarding') location.href = CONFIG.calendarUrl;
});
