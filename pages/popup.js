// Popup del icono: temporizador MM:SS de la fase actual, botón Modo Flow y
// editor de las listas de sitios. Lee estado/ajustes del service worker y
// reacciona en vivo a chrome.storage.onChanged mientras está abierto.
import { CONFIG } from '../common/state.js';

const $ = (id) => document.getElementById(id);
let state = {};
let settings = {};

function fmt(ms) {
  const total = Math.max(0, Math.ceil(ms / 1000));
  const mm = String(Math.floor(total / 60)).padStart(2, '0');
  const ss = String(total % 60).padStart(2, '0');
  return `${mm}:${ss}`;
}

function phaseOf(st, now) {
  if (st.restUntil && st.restUntil > now) return 'rest';
  if (st.mode === 'free' && st.cycleEndsAt && st.cycleEndsAt > now) return 'work';
  return 'idle';
}

// Solo toca el DOM si el texto cambió.
function setText(id, text) {
  const node = $(id);
  if (node.textContent !== text) node.textContent = text;
}

function renderTimer() {
  const now = Date.now();
  const ph = phaseOf(state, now);
  if (ph === 'rest') {
    setText('status', 'Descanso visual');
    setText('countdown', fmt(state.restUntil - now));
    setText('sub', 'de descanso restante');
  } else if (ph === 'work') {
    setText('status', state.flowActive ? '🌊 Modo Flow' : 'Trabajo');
    setText('countdown', fmt(state.cycleEndsAt - now));
    setText('sub', 'para el descanso visual');
  } else {
    setText('countdown', '--:--');
    const labels = {
      onboarding: ['Rutina de inicio', 'Completa tu rutina para navegar'],
      'night-locked': ['Bloqueo nocturno', 'El día terminó'],
      'night-unlocked': ['Noche', 'Navegación desbloqueada'],
      closing: ['Cierre del día', '']
    };
    const [s, sub] = labels[state.mode] || ['—', ''];
    setText('status', s);
    setText('sub', sub);
  }
}

function renderFlow() {
  const now = Date.now();
  const inRest = state.restUntil && state.restUntil > now;
  const used = state.flowUsedToday || 0;
  const max = CONFIG.flowMaxPerDay;
  const eligible = state.mode === 'free' && !inRest && !state.flowActive
    && !state.flowBlockedCycle && used < max;
  $('btn-flow').disabled = !eligible;

  let info;
  if (state.flowActive) info = 'Modo Flow activo 🌊';
  else if (state.mode !== 'free' || inRest) info = 'Disponible durante la navegación';
  else if (used >= max) info = `Límite diario alcanzado (${used}/${max})`;
  else if (state.flowBlockedCycle) info = 'Bloqueado: entraste a redes sociales este ciclo';
  else info = `${max - used} de ${max} usos disponibles hoy`;
  $('flow-info').textContent = info;
}

function render() {
  renderTimer();
  renderFlow();
}

function fillSettings() {
  $('productive').value = (settings.productiveSites || []).join('\n');
  $('social').value = (settings.socialSites || []).join('\n');
}

$('btn-flow').addEventListener('click', async () => {
  $('btn-flow').disabled = true;
  const res = await chrome.runtime.sendMessage({ type: 'ACTIVATE_FLOW' });
  // La respuesta trae el estado tanto si se activó como si no era elegible.
  if (res && res.state) state = res.state;
  render();
});

$('btn-library').addEventListener('click', async () => {
  await chrome.tabs.create({ url: chrome.runtime.getURL('pages/library.html') });
  window.close();
});

$('btn-save').addEventListener('click', async () => {
  const parse = (v) => v.split('\n').map((s) => s.trim()).filter(Boolean);
  $('save-status').textContent = 'Guardando…';
  const res = await chrome.runtime.sendMessage({
    type: 'SAVE_SETTINGS',
    productiveSites: parse($('productive').value),
    socialSites: parse($('social').value)
  });
  if (res && res.ok && res.settings) {
    settings = res.settings;
    fillSettings();
    $('save-status').textContent = 'Guardado ✓';
    setTimeout(() => { $('save-status').textContent = ''; }, 1500);
  } else {
    $('save-status').textContent = 'Error al guardar';
  }
});

// Cambios en vivo mientras el popup está abierto (inicio/fin de ciclo, descanso,
// bloqueo por redes sociales, etc.).
chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== 'local') return;
  if (changes.state) { state = changes.state.newValue || {}; render(); }
  if (changes.settings) { settings = changes.settings.newValue || {}; fillSettings(); }
});

// Carga inicial.
(async () => {
  const [st, se] = await Promise.all([
    chrome.runtime.sendMessage({ type: 'GET_STATE' }),
    chrome.runtime.sendMessage({ type: 'GET_SETTINGS' })
  ]);
  state = st || {};
  settings = se || {};
  fillSettings();
  render();
})();

// La cuenta regresiva avanza sola aunque el estado no cambie (1 vez por segundo,
// escribiendo en el DOM solo lo que cambia).
setInterval(renderTimer, 1000);
