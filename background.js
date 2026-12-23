// Service worker (MV3): máquina de estados del día, alarmas y enforcement de bloqueos.
// Todo el estado vive en chrome.storage.local; las alarmas despiertan al worker.

import {
  CONFIG, dayKeyNow, timeOnLogicalDay, nextDayStart,
  DEFAULT_STATE, getState, setState
} from './common/state.js';

const EXT_URL = chrome.runtime.getURL('');
const PAGES = {
  onboarding: 'pages/onboarding.html',
  questionnaire: 'pages/questionnaire.html',
  closing: 'pages/closing.html'
};

chrome.runtime.onInstalled.addListener(() => init());
chrome.runtime.onStartup.addListener(() => init());

async function init() {
  const st = await ensureDay();
  await scheduleAlarms(st);
  if (st.mode === 'onboarding' || st.mode === 'night-locked') {
    await openLockPage(st.mode);
  }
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
  if (st.mode === 'free') startCycle();
}

function startCycle() {
  chrome.alarms.create('rest-start', { delayInMinutes: CONFIG.cycleMin });
}

chrome.alarms.onAlarm.addListener(async (alarm) => {
  const st = await ensureDay();
  switch (alarm.name) {
    case 'day-reset': {
      const fresh = await getState();
      await scheduleAlarms(fresh);
      if (fresh.mode === 'onboarding') await openLockPage('onboarding');
      break;
    }
    case 'rest-start': {
      if (st.mode === 'free') {
        await setState({ restUntil: Date.now() + CONFIG.restMin * 60000 });
        chrome.alarms.create('rest-end', { delayInMinutes: CONFIG.restMin });
      }
      break;
    }
    case 'rest-end': {
      await setState({ restUntil: 0 });
      if ((await getState()).mode === 'free') startCycle();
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
        await setState({ mode: 'closing', restUntil: 0 });
        chrome.tabs.create({ url: chrome.runtime.getURL(PAGES.closing), active: true });
      }
      break;
    }
  }
});

// ---- Enforcement por redirección: onboarding y bloqueo nocturno ----

chrome.tabs.onCreated.addListener((tab) => enforce(tab.id, tab.pendingUrl || tab.url));
chrome.tabs.onUpdated.addListener((tabId, info, tab) => {
  if (info.status === 'loading' || info.url) enforce(tabId, info.url || tab.url);
});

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
  }
  return { ok: false, error: 'unknown message' };
}
