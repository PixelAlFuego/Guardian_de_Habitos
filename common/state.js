// Estado global y reglas de tiempo del "día lógico" (empieza a las 5:00 A.M.).
// Usado por el service worker y por las páginas de la extensión (módulos ES).

// Ponlo en true para probar con ciclos cortos (1 min de navegación / 30 s de descanso,
// esperas de 5 s en el cuestionario). Recarga la extensión tras cambiarlo.
export const DEBUG = false;

export const CONFIG = {
  dayStartHour: 5,            // el día lógico empieza a las 5:00 A.M.
  defaultClosing: '22:30',    // hora de cierre por defecto
  nightReview: '21:30',       // apertura automática de Google Calendar
  cycleMin: DEBUG ? 1 : 25,   // minutos de navegación libre
  restMin: DEBUG ? 0.5 : 5,   // minutos de descanso visual
  flowCycleMin: DEBUG ? 2 : 40, // minutos de navegación en Modo Flow (concentración)
  flowMaxPerDay: 2,           // activaciones de Modo Flow permitidas por día
  closingAudioMaxMs: 120000,  // tope de reproducción del audio de cierre
  // Duración máxima de una grabación. Igual al tope de cierre para que el
  // mensaje siempre se escuche completo a la hora de cierre.
  maxRecordMs: DEBUG ? 20000 : 120000,
  keepRecentAudios: 3,        // audios diarios NO guardados que se conservan (margen de error)
  waitStepSecs: DEBUG ? 5 : 60, // espera obligatoria entre pasos del cuestionario
  reflectionMinChars: 300,
  calendarUrl: 'https://calendar.google.com/calendar/u/0/r'
};

// Clave del día lógico: la fecha local de (ahora - 5 horas).
export function dayKeyNow(now = Date.now()) {
  const d = new Date(now - CONFIG.dayStartHour * 3600 * 1000);
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

// Timestamp de una hora "HH:MM" dentro de un día lógico. Las horas entre
// 00:00 y 04:59 pertenecen a la madrugada siguiente del mismo día lógico.
export function timeOnLogicalDay(dayKey, hhmm) {
  const [y, m, d] = dayKey.split('-').map(Number);
  const [hh, mm] = hhmm.split(':').map(Number);
  const date = new Date(y, m - 1, d, hh, mm, 0, 0);
  if (hh < CONFIG.dayStartHour) date.setDate(date.getDate() + 1);
  return date.getTime();
}

// Próximas 5:00 A.M. (inicio del siguiente día lógico).
export function nextDayStart(now = Date.now()) {
  const d = new Date(now);
  d.setHours(CONFIG.dayStartHour, 0, 0, 0);
  if (d.getTime() <= now) d.setDate(d.getDate() + 1);
  return d.getTime();
}

// mode: 'onboarding' | 'free' | 'closing' | 'night-locked' | 'night-unlocked'
export const DEFAULT_STATE = {
  dayKey: '',
  mode: 'onboarding',
  closingTime: CONFIG.defaultClosing,
  onboardingDone: false,
  restUntil: 0,               // timestamp fin del descanso visual; 0 = sin descanso
  cycleStartedAt: 0,          // timestamp de inicio de la fase de trabajo actual
  cycleEndsAt: 0,             // timestamp de fin de la fase de trabajo (inicio del descanso); 0 = sin ciclo
  flowActive: false,          // el ciclo actual es una sesión de Modo Flow (40 min)
  flowUsedToday: 0,           // activaciones de Modo Flow hoy (se reinicia con el día lógico)
  flowBlockedCycle: false,    // se entró a una red social en este ciclo → Modo Flow bloqueado
  nightCalendarOpened: false,
  closingDone: false,
  qStep: 0                    // progreso del cuestionario anti-insomnio
};

export async function getState() {
  const { state } = await chrome.storage.local.get('state');
  return { ...DEFAULT_STATE, ...(state || {}) };
}

// Las escrituras se encolan: setState es leer → mezclar → escribir, y si dos
// llamadas se solapan (p. ej. la alarma de descanso y la detección de redes
// sociales) la segunda pisaría el cambio de la primera. La cola es por
// contexto (service worker, cada página), que es donde ocurren los solapes.
let stateWriteQueue = Promise.resolve();

export function setState(patch) {
  const run = stateWriteQueue.then(async () => {
    const st = { ...(await getState()), ...patch };
    await chrome.storage.local.set({ state: st });
    return st;
  });
  stateWriteQueue = run.catch(() => {}); // un fallo no bloquea las siguientes
  return run;
}

// Ajustes persistentes del usuario (clave "settings"): a diferencia de "state",
// NO se reinician con el día lógico. Aquí viven las listas editables de sitios.
export const DEFAULT_SETTINGS = {
  // Sitios "productivos": durante el descanso visual NO se tapan con la pantalla negra.
  productiveSites: ['calendar.google.com'],
  // Redes sociales: mirarlas en la pestaña ACTIVA durante el ciclo desactiva el Modo Flow.
  socialSites: [
    'youtube.com', 'instagram.com', 'tiktok.com',
    'twitter.com', 'x.com', 'facebook.com', 'reddit.com'
  ]
};

export async function getSettings() {
  const { settings } = await chrome.storage.local.get('settings');
  return { ...DEFAULT_SETTINGS, ...(settings || {}) };
}

let settingsWriteQueue = Promise.resolve();

export function setSettings(patch) {
  const run = settingsWriteQueue.then(async () => {
    const s = { ...(await getSettings()), ...patch };
    await chrome.storage.local.set({ settings: s });
    return s;
  });
  settingsWriteQueue = run.catch(() => {});
  return run;
}

// Normaliza una entrada de dominio: minúsculas, sin protocolo, sin "www.",
// sin ruta ni puerto. Devuelve '' si no queda nada válido.
export function normalizeDomain(raw) {
  let d = String(raw || '').trim().toLowerCase();
  if (!d) return '';
  d = d.replace(/^[a-z]+:\/\//, '');   // quita http:// https:// etc.
  d = d.split('/')[0];                  // quita la ruta
  d = d.split('?')[0].split('#')[0];    // por si acaso
  d = d.split(':')[0];                  // quita el puerto
  d = d.replace(/^www\./, '');          // quita www.
  return d.trim();
}

// ¿El hostname coincide con algún dominio de la lista? Coincide si es igual
// o si es un subdominio (termina en ".<dominio>").
export function hostMatches(hostname, list) {
  const host = String(hostname || '').toLowerCase().replace(/^www\./, '');
  if (!host || !Array.isArray(list)) return false;
  return list.some((raw) => {
    const d = normalizeDomain(raw);
    return d && (host === d || host.endsWith('.' + d));
  });
}
