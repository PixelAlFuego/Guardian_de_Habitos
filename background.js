// Service worker (MV3): máquina de estados del día, alarmas y enforcement de bloqueos.
// Todo el estado vive en chrome.storage.local; las alarmas despiertan al worker.

import {
  CONFIG, dayKeyNow, timeOnLogicalDay, nextDayStart,
  DEFAULT_STATE, getState, setState,
  getSettings, setSettings, normalizeDomain, hostMatches
} from './common/state.js';

const EXT_URL = chrome.runtime.getURL('');

// Caché en memoria (el service worker puede suspenderse y perderla; se repuebla
// al revivir). Evita leer storage una vez por segundo para pintar el badge.
let cachedState = null;
let cachedSettings = null;
let badgeInterval = null;

async function getCachedState() {
  if (!cachedState) cachedState = await getState();
  return cachedState;
}
async function getCachedSettings() {
  if (!cachedSettings) cachedSettings = await getSettings();
  return cachedSettings;
}

// Mantiene la caché fresca ante cualquier escritura (incluidas las propias) y
// repinta el badge al instante en cada cambio de estado.
chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== 'local') return;
  if (changes.state) { cachedState = changes.state.newValue; updateBadge(); }
  if (changes.settings) cachedSettings = changes.settings.newValue;
});
const PAGES = {
  onboarding: 'pages/onboarding.html',
  questionnaire: 'pages/questionnaire.html',
  closing: 'pages/closing.html'
};

chrome.runtime.onInstalled.addListener(() => init());
chrome.runtime.onStartup.addListener(() => init());

async function init() {
  const st = await ensureDay();
  cachedState = st;
  // Persiste los ajustes por defecto en storage para que el content script
  // (que lee storage directamente) vea la lista blanca desde la primera vez.
  cachedSettings = await setSettings({});
  await scheduleAlarms(st);
  injectIntoOpenTabs();  // cubre las pestañas ya abiertas al instalar/recargar
  ensureBadgeInterval();
  updateBadge();
  if (st.mode === 'onboarding' || st.mode === 'night-locked') {
    await openLockPage(st.mode);
  }
}

// Los content scripts del manifest solo entran en páginas que se cargan DESPUÉS
// de instalar/recargar la extensión; las pestañas ya abiertas se quedan sin
// overlay. Aquí lo inyectamos a mano en todas las pestañas http(s) existentes.
async function injectIntoOpenTabs() {
  let tabs = [];
  try { tabs = await chrome.tabs.query({ url: ['http://*/*', 'https://*/*'] }); } catch (_) { return; }
  for (const tab of tabs) {
    if (!tab.id) continue;
    try {
      await chrome.scripting.insertCSS({ target: { tabId: tab.id }, files: ['content/overlay.css'] });
      await chrome.scripting.executeScript({ target: { tabId: tab.id }, files: ['content/overlay.js'] });
    } catch (_) { /* pestaña no inyectable: Web Store, PDF, view-source, etc. */ }
  }
}

// ---- Badge dinámico: cuenta regresiva MM:SS en el icono ----

function formatMMSS(ms) {
  const total = Math.max(0, Math.ceil(ms / 1000));
  const mm = String(Math.floor(total / 60)).padStart(2, '0');
  const ss = String(total % 60).padStart(2, '0');
  return `${mm}:${ss}`;
}

async function updateBadge() {
  const st = await getCachedState();
  const now = Date.now();
  let text = '';
  let color = '#2b6cb0';
  if (st.restUntil && st.restUntil > now) {
    text = formatMMSS(st.restUntil - now);
    color = '#2b6cb0';                                 // azul: descanso visual
  } else if (st.mode === 'free' && st.cycleEndsAt && st.cycleEndsAt > now) {
    text = formatMMSS(st.cycleEndsAt - now);
    color = st.flowActive ? '#6b46c1' : '#2f855a';     // morado en Flow, verde normal
  }
  try {
    await chrome.action.setBadgeText({ text });
    if (text) await chrome.action.setBadgeBackgroundColor({ color });
  } catch (_) { /* action aún no disponible */ }
}

function ensureBadgeInterval() {
  if (badgeInterval) return;
  badgeInterval = setInterval(updateBadge, 1000);
}

// Recalcula el día lógico y el modo. Solo escribe en storage si algo cambió.
async function ensureDay() {
  const st = await getState();
  const now = Date.now();
  const dk = dayKeyNow(now);
  let next = st;
  let changed = false;

  if (st.dayKey !== dk) {
    next = {
      ...DEFAULT_STATE,
      dayKey: dk,
      mode: 'onboarding'
    };
    changed = true;
  }

  // Si ya pasó la hora de cierre (con 2 min de gracia para que la secuencia de
  // cierre con audio pueda ejecutarse primero) y no estamos en un modo nocturno,
  // se activa el bloqueo. Cubre también el caso de abrir Chrome por primera vez
  // después de la hora de cierre sin haber hecho la rutina de inicio.
  const closingMs = timeOnLogicalDay(next.dayKey, next.closingTime);
  const nightModes = ['closing', 'night-locked', 'night-unlocked'];
  if (!nightModes.includes(next.mode) && now >= closingMs + 2 * 60 * 1000) {
    next = { ...next, mode: 'night-locked', restUntil: 0 };
    changed = true;
  }

  // Si la secuencia de cierre quedó a medias (p. ej. se cerró la pestaña de
  // cierre sin terminar), a los 5 min pasa directo al bloqueo nocturno.
  if (next.mode === 'closing' && now >= closingMs + 5 * 60 * 1000) {
    next = { ...next, mode: 'night-locked', closingDone: true, restUntil: 0 };
    changed = true;
  }

  if (changed) await setState(next);
  return changed ? await getState() : st;
}

async function scheduleAlarms(st) {
  await chrome.alarms.clearAll();
  const now = Date.now();

  // Latido para refrescar el badge y revivir el intervalo tras suspensiones del
  // service worker (~30 s es el mínimo permitido en MV3).
  chrome.alarms.create('badge-tick', { periodInMinutes: 0.5 });

  // Reinicio del día a las 5:00 A.M. (aunque el navegador siga abierto).
  chrome.alarms.create('day-reset', { when: nextDayStart(now) });

  // Revisión nocturna: abrir Google Calendar a las 9:30 P.M.
  const review = timeOnLogicalDay(st.dayKey, CONFIG.nightReview);
  if (review > now && !st.nightCalendarOpened) {
    chrome.alarms.create('night-review', { when: review });
  }

  // Hora de cierre del día.
  if (!st.closingDone) {
    const closing = timeOnLogicalDay(st.dayKey, st.closingTime);
    if (closing > now) chrome.alarms.create('closing-time', { when: closing });
  }

  // Ciclo de descanso visual 25/5, solo durante navegación libre.
  if (st.mode === 'free') await startCycle();
}

// Arranca una nueva fase de trabajo (25 min normal). Guarda los timestamps que
// alimentan el badge y resetea las banderas de Flow (ciclo "limpio").
async function startCycle() {
  const now = Date.now();
  const end = now + CONFIG.cycleMin * 60000;
  await setState({
    cycleStartedAt: now,
    cycleEndsAt: end,
    restUntil: 0,
    flowActive: false,
    flowBlockedCycle: false
  });
  await chrome.alarms.clear('rest-start');
  chrome.alarms.create('rest-start', { when: end });
  ensureBadgeInterval();
  updateBadge();
}

chrome.alarms.onAlarm.addListener(async (alarm) => {
  // El latido del badge no necesita recalcular el día lógico.
  if (alarm.name === 'badge-tick') {
    ensureBadgeInterval();
    updateBadge();
    return;
  }
  const st = await ensureDay();
  ensureBadgeInterval();
  switch (alarm.name) {
    case 'day-reset': {
      const fresh = await getState();
      await scheduleAlarms(fresh);
      if (fresh.mode === 'onboarding') await openLockPage('onboarding');
      break;
    }
    case 'rest-start': {
      if (st.mode === 'free') {
        await setState({ restUntil: Date.now() + CONFIG.restMin * 60000, cycleEndsAt: 0 });
        chrome.alarms.create('rest-end', { delayInMinutes: CONFIG.restMin });
      }
      break;
    }
    case 'rest-end': {
      await setState({ restUntil: 0 });
      if ((await getState()).mode === 'free') await startCycle();
      break;
    }
    case 'night-review': {
      if (st.mode === 'free' && !st.nightCalendarOpened) {
        await setState({ nightCalendarOpened: true });
        chrome.tabs.create({ url: CONFIG.calendarUrl, active: true });
      }
      break;
    }
    case 'closing-time': {
      if (st.mode === 'free') {
        await setState({ mode: 'closing', restUntil: 0, cycleEndsAt: 0 });
        chrome.tabs.create({ url: chrome.runtime.getURL(PAGES.closing), active: true });
      }
      break;
    }
  }
  updateBadge();
});

// ---- Enforcement por redirección: onboarding y bloqueo nocturno ----

chrome.tabs.onCreated.addListener((tab) => enforce(tab.id, tab.pendingUrl || tab.url));
chrome.tabs.onUpdated.addListener((tabId, info, tab) => {
  if (info.status === 'loading' || info.url) enforce(tabId, info.url || tab.url);
  // Anti-distracción del Modo Flow: solo cuenta si el usuario está MIRANDO la
  // pestaña (activa + ventana con foco), no las de segundo plano (p. ej. música).
  if (info.url) maybePenalizeTab(tabId);
});

// ---- Detección de redes sociales en la pestaña activa (regla del Modo Flow) ----

chrome.tabs.onActivated.addListener(({ tabId }) => maybePenalizeTab(tabId));

chrome.windows.onFocusChanged.addListener(async (windowId) => {
  if (windowId === chrome.windows.WINDOW_ID_NONE) return; // Chrome perdió el foco
  try {
    const [tab] = await chrome.tabs.query({ active: true, windowId });
    if (tab) await checkSocialUrl(tab.url || tab.pendingUrl); // la ventana acaba de recibir foco
  } catch (_) { /* ventana sin pestañas accesibles */ }
});

// ¿El usuario está realmente viendo esta pestaña? (activa y en la ventana con
// foco). Se resuelve en el momento para no depender de estado en memoria que el
// service worker pierde al suspenderse.
async function isUserLookingAt(tab) {
  if (!tab || !tab.active) return false;
  try {
    const win = await chrome.windows.getLastFocused();
    return !!win && win.focused && win.id === tab.windowId;
  } catch (_) { return false; }
}

async function maybePenalizeTab(tabId) {
  try {
    const tab = await chrome.tabs.get(tabId);
    if (await isUserLookingAt(tab)) await checkSocialUrl(tab.url || tab.pendingUrl);
  } catch (_) { /* pestaña cerrada */ }
}

// Marca el ciclo actual como "sucio" (Flow bloqueado) si el usuario está mirando
// una red social. Se limpia al empezar el siguiente ciclo (startCycle).
async function checkSocialUrl(url) {
  if (!url) return;
  const st = await getCachedState();
  if (st.mode !== 'free') return;
  if (st.restUntil && st.restUntil > Date.now()) return; // durante el descanso no cuenta
  if (st.flowBlockedCycle) return;                        // ya está bloqueado este ciclo
  let host = '';
  try { host = new URL(url).hostname; } catch (_) { return; }
  const settings = await getCachedSettings();
  if (hostMatches(host, settings.socialSites)) {
    await setState({ flowBlockedCycle: true });
  }
}

function lockTarget(mode) {
  if (mode === 'onboarding') return PAGES.onboarding;
  if (mode === 'night-locked') return PAGES.questionnaire;
  return null;
}

async function enforce(tabId, url) {
  if (typeof tabId !== 'number') return;
  if (url && url.startsWith(EXT_URL)) return;
  // Válvula de seguridad: no bloquear páginas internas de Chrome (excepto la
  // nueva pestaña) para que siempre se pueda administrar la extensión.
  if (url && url.startsWith('chrome://') && !url.startsWith('chrome://newtab')) return;
  if (url && url.startsWith('devtools://')) return;

  const st = await ensureDay();
  const target = lockTarget(st.mode);
  if (!target) return;
  try {
    await chrome.tabs.update(tabId, { url: chrome.runtime.getURL(target) });
  } catch (_) { /* pestaña cerrada o protegida */ }
}

async function openLockPage(mode) {
  const target = lockTarget(mode);
  if (!target) return;
  const url = chrome.runtime.getURL(target);
  // query({url}) no admite patrones chrome-extension://, se filtra a mano.
  const all = await chrome.tabs.query({});
  const existing = all.filter((t) => t.url && t.url.startsWith(url));
  if (existing.length) {
    chrome.tabs.update(existing[0].id, { active: true });
  } else {
    chrome.tabs.create({ url, active: true });
  }
}

// ---- Mensajes desde páginas de la extensión y content scripts ----

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  handleMessage(msg, sender).then(sendResponse).catch((e) => sendResponse({ ok: false, error: String(e) }));
  return true; // respuesta asíncrona
});

async function handleMessage(msg, sender) {
  switch (msg && msg.type) {
    case 'GET_STATE':
      return await ensureDay();

    case 'ONBOARDING_COMPLETE': {
      await ensureDay();
      const st = await setState({
        onboardingDone: true,
        mode: 'free',
        closingTime: msg.closingTime || CONFIG.defaultClosing
      });
      await scheduleAlarms(st);
      // Disparador de calendario: la misma pestaña de onboarding pasa a Calendar.
      if (sender.tab) chrome.tabs.update(sender.tab.id, { url: CONFIG.calendarUrl });
      return { ok: true };
    }

    case 'CLOSING_DONE': {
      await setState({ mode: 'night-locked', closingDone: true, restUntil: 0 });
      await chrome.alarms.clear('rest-start');
      await chrome.alarms.clear('rest-end');
      const wins = await chrome.windows.getAll();
      for (const w of wins) {
        try { await chrome.windows.remove(w.id); } catch (_) { /* ya cerrada */ }
      }
      return { ok: true };
    }

    case 'QUESTIONNAIRE_COMPLETE': {
      await setState({ mode: 'night-unlocked', qStep: 0 });
      if (sender.tab) {
        try { await chrome.tabs.update(sender.tab.id, { url: 'chrome://newtab/' }); } catch (_) {}
      }
      return { ok: true };
    }

    // El botón del overlay en pestañas ya abiertas pide navegar a la página de bloqueo.
    case 'OPEN_LOCK_PAGE': {
      const st = await getState();
      const target = lockTarget(st.mode);
      if (target && sender.tab) {
        chrome.tabs.update(sender.tab.id, { url: chrome.runtime.getURL(target) });
      }
      return { ok: true };
    }

    case 'GET_SETTINGS':
      return await getSettings();

    // El popup activa el Modo Flow: extiende el ciclo actual a 40 min.
    case 'ACTIVATE_FLOW': {
      const st = await ensureDay();
      const now = Date.now();
      const inRest = st.restUntil && st.restUntil > now;
      const eligible = st.mode === 'free' && !inRest && !st.flowActive
        && !st.flowBlockedCycle && st.flowUsedToday < CONFIG.flowMaxPerDay;
      if (!eligible) return { ok: false, reason: 'not-eligible', state: st };
      const base = st.cycleStartedAt || now;
      const end = Math.max(base + CONFIG.flowCycleMin * 60000, now + 1000);
      await chrome.alarms.clear('rest-start');
      chrome.alarms.create('rest-start', { when: end });
      const ns = await setState({
        cycleEndsAt: end,
        flowActive: true,
        flowUsedToday: st.flowUsedToday + 1
      });
      cachedState = ns;
      ensureBadgeInterval();
      updateBadge();
      return { ok: true, state: ns };
    }

    // El popup guarda las listas editables de sitios.
    case 'SAVE_SETTINGS': {
      const clean = (arr) => Array.isArray(arr)
        ? [...new Set(arr.map(normalizeDomain).filter(Boolean))]
        : undefined;
      const patch = {};
      const p = clean(msg.productiveSites);
      const s = clean(msg.socialSites);
      if (p) patch.productiveSites = p;
      if (s) patch.socialSites = s;
      const ns = await setSettings(patch);
      cachedSettings = ns;
      return { ok: true, settings: ns };
    }
  }
  return { ok: false, error: 'unknown message' };
}
