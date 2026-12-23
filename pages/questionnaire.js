// Cuestionario anti-insomnio (mixto): transcripciones exactas con pegado
// bloqueado, preguntas de reflexión con mínimo de caracteres y esperas
// obligatorias entre pasos. El progreso (qStep) se guarda en el estado para
// que recargar la página no reinicie los pasos ya completados.
import { CONFIG, getState, setState } from '../common/state.js';

const $container = document.getElementById('step-container');
const $progress = document.getElementById('progress');

const P1 =
  'La higiene del sueño es el conjunto de hábitos y condiciones que favorecen un descanso ' +
  'profundo y reparador. La exposición a pantallas brillantes durante la noche retrasa la ' +
  'liberación de melatonina, la hormona que le indica al cuerpo que es momento de dormir, ' +
  'y por eso cada minuto adicional frente al navegador aleja un poco más el inicio del sueño.';

const P2 =
  'Dormir menos de siete horas de manera sostenida deteriora la memoria, la capacidad de ' +
  'concentración y la regulación emocional, y aumenta el riesgo de enfermedades metabólicas ' +
  'y cardiovasculares. Ninguna página web que pueda visitar esta noche es más valiosa que ' +
  'el proceso de reparación que mi cerebro realiza mientras duermo profundamente.';

const STEPS = [
  { type: 'transcribe', text: P1 },
  { type: 'wait' },
  { type: 'transcribe', text: P2 },
  { type: 'wait' },
  {
    type: 'reflect',
    question: '¿Por qué necesitas usar el navegador ahora mismo en lugar de irte a dormir? Explica en detalle qué es tan urgente que no puede esperar a mañana.'
  },
  { type: 'wait' },
  {
    type: 'reflect',
    question: '¿Cómo te vas a sentir mañana si te acuestas tarde hoy? Describe cómo afectará a tu energía, tu ánimo y tus planes del día.'
  }
];

let waitInterval = null; // espera obligatoria en curso (solo una a la vez)
let busy = false;        // evita avanzar dos veces por un doble clic

function normalize(s) {
  return s.replace(/\s+/g, ' ').trim();
}

function el(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  Object.assign(node, props);
  node.append(...children);
  return node;
}

async function renderStep() {
  const st = await getState();
  clearInterval(waitInterval);
  waitInterval = null;

  if (st.mode !== 'night-locked') {
    // Ya desbloqueado (u otro estado): no hay nada que hacer aquí.
    $progress.textContent = '';
    $container.replaceChildren(
      el('p', { className: 'ok', textContent: 'El navegador no está bloqueado ahora mismo. Puedes cerrar esta pestaña.' })
    );
    return;
  }

  const idx = Math.min(st.qStep || 0, STEPS.length);
  if (idx >= STEPS.length) {
    await finish();
    return;
  }

  $progress.textContent = `Paso ${idx + 1} de ${STEPS.length}`;
  const step = STEPS[idx];
  $container.replaceChildren();

  if (step.type === 'transcribe') renderTranscribe(step, idx);
  else if (step.type === 'reflect') renderReflect(step, idx);
  else renderWait(idx);
}

function blockPaste(textarea) {
  ['paste', 'drop'].forEach((ev) =>
    textarea.addEventListener(ev, (e) => e.preventDefault())
  );
  textarea.addEventListener('contextmenu', (e) => e.preventDefault());
}

function renderTranscribe(step, idx) {
  const quote = el('div', { className: 'quote', textContent: step.text });
  const textarea = el('textarea', { placeholder: 'Escribe aquí el texto, exactamente igual…' });
  const error = el('div', { className: 'error' });
  const btn = el('button', { textContent: 'Verificar transcripción' });
  blockPaste(textarea);

  btn.addEventListener('click', async () => {
    if (normalize(textarea.value) === normalize(step.text)) {
      btn.disabled = true;
      await advance(idx);
    } else {
      error.textContent = 'La transcripción no coincide exactamente. Revisa tildes, mayúsculas y puntuación.';
    }
  });

  $container.append(
    el('h2', { textContent: 'Transcribe el siguiente texto exactamente (no se puede pegar):' }),
    quote, textarea, error, btn
  );
}

function renderReflect(step, idx) {
  const textarea = el('textarea', { placeholder: 'Escribe tu respuesta aquí…' });
  const counter = el('p', { className: 'muted', textContent: `0 / ${CONFIG.reflectionMinChars} caracteres` });
  const error = el('div', { className: 'error' });
  const btn = el('button', { textContent: 'Enviar respuesta', disabled: true });
  blockPaste(textarea);

  textarea.addEventListener('input', () => {
    const len = textarea.value.trim().length;
    counter.textContent = `${len} / ${CONFIG.reflectionMinChars} caracteres`;
    btn.disabled = len < CONFIG.reflectionMinChars;
  });

  btn.addEventListener('click', () => {
    btn.disabled = true;
    advance(idx);
  });

  $container.append(
    el('h2', { textContent: 'Responde con sinceridad y detalle:' }),
    el('p', { textContent: step.question }),
    textarea, counter, error, btn
  );
}

function renderWait(idx) {
  const countdown = el('div', { className: 'big-countdown' });
  $container.append(
    el('h2', { textContent: 'Espera obligatoria' }),
    el('p', { textContent: 'Respira hondo. Aprovecha para preguntarte si de verdad quieres seguir despierto.' }),
    countdown
  );

  const deadline = Date.now() + CONFIG.waitStepSecs * 1000;
  clearInterval(waitInterval);
  waitInterval = setInterval(() => {
    const secs = Math.max(0, Math.ceil((deadline - Date.now()) / 1000));
    const text = `${secs}`;
    if (countdown.textContent !== text) countdown.textContent = text;
    if (secs <= 0) {
      clearInterval(waitInterval);
      waitInterval = null;
      advance(idx);
    }
  }, 250);
  countdown.textContent = `${CONFIG.waitStepSecs}`;
}

async function advance(idx) {
  if (busy) return;
  busy = true;
  try {
    await setState({ qStep: idx + 1 });
    if (idx + 1 >= STEPS.length) {
      await finish();
    } else {
      await renderStep();
    }
  } finally {
    busy = false;
  }
}

async function finish() {
  $progress.textContent = '';
  $container.replaceChildren(
    el('p', { className: 'ok', textContent: 'Cuestionario completado. Desbloqueando el navegador…' })
  );
  await chrome.runtime.sendMessage({ type: 'QUESTIONNAIRE_COMPLETE' });
}

renderStep();
