// Simulador mínimo de la API chrome.* para cargar las páginas de la extensión
// en una página normal. Estado inicial: ?state=<json>. Registra mensajes,
// pestañas creadas, errores y streams de micrófono para que las pruebas los lean.
(() => {
  const params = new URLSearchParams(location.search);
  const data = {
    state: JSON.parse(params.get('state') || '{"mode":"onboarding"}'),
    settings: {}
  };
  const listeners = [];
  window.__sent = [];
  window.__tabsCreated = [];
  window.__errors = [];
  window.__streams = [];

  window.addEventListener('error', (e) => window.__errors.push(String(e.message)));
  window.addEventListener('unhandledrejection', (e) => window.__errors.push('rejection: ' + String(e.reason && (e.reason.stack || e.reason))));

  const origGUM = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
  navigator.mediaDevices.getUserMedia = async (c) => {
    const s = await origGUM(c);
    window.__streams.push(s);
    return s;
  };

  const responses = {
    GET_STATE: () => data.state,
    GET_SETTINGS: () => data.settings,
    ONBOARDING_COMPLETE: () => ({ ok: true }),
    CLOSING_DONE: () => ({ ok: true }),
    QUESTIONNAIRE_COMPLETE: () => ({ ok: true }),
    ACTIVATE_FLOW: () => ({ ok: false, state: data.state }),
    OPEN_LOCK_PAGE: () => ({ ok: true })
  };

  const mock = {
    runtime: {
      id: 'test-extension',
      getURL: (p) => '/ext/' + p,
      sendMessage: async (msg) => {
        window.__sent.push(msg);
        const fn = responses[msg && msg.type];
        return fn ? fn(msg) : { ok: false };
      }
    },
    tabs: {
      create: async (o) => { window.__tabsCreated.push(o); return { id: 1 }; }
    },
    storage: {
      local: {
        get: async (keys) => {
          const out = {};
          (Array.isArray(keys) ? keys : [keys]).forEach((k) => { if (k in data) out[k] = data[k]; });
          return out;
        },
        set: async (obj) => {
          const changes = {};
          for (const [k, v] of Object.entries(obj)) {
            changes[k] = { oldValue: data[k], newValue: v };
            data[k] = v;
          }
          listeners.forEach((l) => l(changes, 'local'));
        }
      },
      onChanged: {
        addListener: (f) => listeners.push(f),
        removeListener: (f) => { const i = listeners.indexOf(f); if (i >= 0) listeners.splice(i, 1); }
      }
    }
  };
  Object.defineProperty(window, 'chrome', { value: mock, configurable: true, writable: true });
  window.__mockData = data;
  window.__listeners = listeners;
})();
