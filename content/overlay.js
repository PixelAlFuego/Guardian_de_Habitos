// Content script: pantalla de bloqueo inyectada en todas las páginas web.
// Tres estados posibles, leídos de chrome.storage.local (clave "state"):
//  - restUntil > ahora        → descanso visual: pantalla negra con cuenta regresiva
//  - mode "onboarding"        → invita a completar la rutina de inicio
//  - mode "night-locked"      → invita al cuestionario de desbloqueo nocturno
//
// Rendimiento: mientras no hay bloqueo, este script no tiene temporizadores
// ni listeners de teclado/rueda (que harían más lento el scroll de la página);
// solo escucha cambios de estado. La pantalla vive en un Shadow DOM cerrado,
// así los estilos de la web no la deforman y no se carga CSS en cada página.
(() => {
  'use strict';

  const TAKEOVER_EVENT = 'gh-overlay-takeover';
  const HOST_TAG = 'gh-overlay-root';
  const BLOCKED_EVENTS = ['keydown', 'keyup', 'keypress', 'wheel', 'touchmove'];

  // ---- Relevo de instancias ----
  // Si la extensión se recarga o actualiza, el script anterior queda "huérfano"
  // (sin conexión con la extensión). Esta instancia le pide que se desmonte,
  // tanto si comparte contexto con ella como si no.
  try {
    if (window.__ghOverlay && typeof window.__ghOverlay.destroy === 'function') window.__ghOverlay.destroy();
  } catch (_) { /* instancia anterior ya inválida */ }
  document.dispatchEvent(new CustomEvent(TAKEOVER_EVENT));
  document.querySelectorAll(HOST_TAG).forEach((n) => n.remove());
  // Restos de la versión 1.0 (overlay sin Shadow DOM).
  const legacy = document.getElementById('gh-overlay');
  if (legacy) {
    legacy.remove();
    document.documentElement.style.removeProperty('overflow');
  }

  const CSS = `
    .ov {
      all: initial;
      position: fixed; inset: 0;
      display: flex; flex-direction: column; align-items: center; justify-content: center;
      gap: 24px; padding: 24px; box-sizing: border-box;
      background: #000; color: #e8e8e8;
      font-family: system-ui, -apple-system, "Segoe UI", sans-serif;
      text-align: center; cursor: default; user-select: none;
    }
    .title { font-size: 22px; font-weight: 600; letter-spacing: .5px; max-width: 560px; line-height: 1.5; }
    .countdown { font-size: 96px; font-weight: 200; font-variant-numeric: tabular-nums; letter-spacing: 4px; }
    .hint { font-size: 14px; color: #888; max-width: 480px; line-height: 1.6; }
    .btn {
      all: initial; box-sizing: border-box;
      background: #2b6cb0; color: #fff; border-radius: 8px; padding: 14px 28px;
      font: 600 16px system-ui, -apple-system, "Segoe UI", sans-serif; cursor: pointer;
    }
    .btn:hover { background: #2c5282; }
    .btn:focus-visible { outline: 2px solid #90cdf4; outline-offset: 3px; }
    [hidden] { display: none !important; }
  `;

  const ac = new AbortController(); // listeners permanentes de esta instancia
  let state = {};
  let settings = {};
  let host = null;
  let els = null;
  let kind = 'none';        // pantalla visible: 'none' | 'rest' | 'onboarding' | 'night'
  let blockAc = null;       // listeners de bloqueo: solo existen mientras se ve la pantalla
  let savedOverflow = null; // overflow original de <html>, si la extensión lo cambió
  let tickTimer = null;
  let lastText = '';
  let destroyed = false;

  // ¿Sigue conectada la extensión? Tras recargarla, chrome.runtime.id desaparece.
  function alive() {
    try { return !!(chrome.runtime && chrome.runtime.id); } catch (_) { return false; }
  }

  function setImportant(node, prop, value) {
    node.style.setProperty(prop, value, 'important');
  }

  function ensureOverlay() {
    if (host) return;
    host = document.createElement(HOST_TAG);
    // Estilos del host en línea y con !important: la página no puede tocar el
    // interior del Shadow DOM, pero sí el elemento host.
    setImportant(host, 'all', 'initial');
    setImportant(host, 'position', 'fixed');
    setImportant(host, 'inset', '0');
    setImportant(host, 'z-index', '2147483647');
    setImportant(host, 'display', 'none');
    const root = host.attachShadow({ mode: 'closed' });

    // Hoja construida (no <style>): no la bloquea la CSP de la página.
    try {
      const sheet = new CSSStyleSheet();
      sheet.replaceSync(CSS);
      root.adoptedStyleSheets = [sheet];
    } catch (_) {
      const style = document.createElement('style');
      style.textContent = CSS;
      root.append(style);
    }

    const box = document.createElement('div');
    box.className = 'ov';
    box.setAttribute('role', 'dialog');
    box.setAttribute('aria-modal', 'true');
    const title = document.createElement('div');
    title.className = 'title';
    const countdown = document.createElement('div');
    countdown.className = 'countdown';
    const hint = document.createElement('div');
    hint.className = 'hint';
    const btn = document.createElement('button');
    btn.className = 'btn';
    btn.type = 'button';
    btn.addEventListener('click', () => {
      if (!alive()) { destroy(); return; }
      try {
        const p = chrome.runtime.sendMessage({ type: 'OPEN_LOCK_PAGE' });
        if (p && p.catch) p.catch(() => {});
      } catch (_) { destroy(); }
    }, { signal: ac.signal });
    box.append(title, countdown, hint, btn);
    root.append(box);
    els = { title, countdown, hint, btn };
  }

  function attachHost() {
    if (host.isConnected) return;
    const parent = document.body || document.documentElement;
    if (parent) parent.appendChild(host);
  }

  // ---- Bloqueo de la página (solo mientras la pantalla está visible) ----

  function blockEvent(e) {
    // Deja pasar lo que ocurre dentro de la pantalla (el botón).
    if (host && e.composedPath().includes(host)) return;
    e.preventDefault();
    e.stopPropagation();
  }

  function lockPage() {
    if (!blockAc) {
      blockAc = new AbortController();
      BLOCKED_EVENTS.forEach((ev) => {
        window.addEventListener(ev, blockEvent, { capture: true, passive: false, signal: blockAc.signal });
      });
    }
    if (!savedOverflow) {
      const s = document.documentElement.style;
      savedOverflow = { value: s.getPropertyValue('overflow'), priority: s.getPropertyPriority('overflow') };
      s.setProperty('overflow', 'hidden', 'important');
    }
  }

  function unlockPage() {
    if (blockAc) {
      blockAc.abort();
      blockAc = null;
    }
    if (savedOverflow) {
      const s = document.documentElement.style;
      // Restaura el valor que tenía la página, salvo que ella lo haya cambiado después.
      if (s.getPropertyValue('overflow') === 'hidden' && s.getPropertyPriority('overflow') === 'important') {
        if (savedOverflow.value) s.setProperty('overflow', savedOverflow.value, savedOverflow.priority);
        else s.removeProperty('overflow');
      }
      savedOverflow = null;
    }
  }

  // ---- Cuenta regresiva del descanso ----

  function formatMMSS(ms) {
    const total = Math.max(0, Math.ceil(ms / 1000));
    return `${String(Math.floor(total / 60)).padStart(2, '0')}:${String(total % 60).padStart(2, '0')}`;
  }

  function stopTick() {
    if (tickTimer) {
      clearTimeout(tickTimer);
      tickTimer = null;
    }
  }

  // Una actualización por segundo, alineada al cambio de segundo, y solo con la
  // pestaña visible (en segundo plano se pausa y se retoma al volver).
  function startTick() {
    stopTick();
    if (document.hidden) return;
    const step = () => {
      tickTimer = null;
      if (!alive()) { destroy(); return; }
      const remaining = (state.restUntil || 0) - Date.now();
      if (remaining <= 0) {
        // No esperar a la alarma del service worker: al llegar a cero se libera.
        render({ ...state, restUntil: 0 });
        return;
      }
      const text = formatMMSS(remaining);
      if (text !== lastText) {
        els.countdown.textContent = text;
        lastText = text;
      }
      tickTimer = setTimeout(step, (remaining % 1000) + 20);
    };
    step();
  }

  // ---- Mostrar / ocultar ----

  function show(nextKind) {
    ensureOverlay();
    attachHost();
    if (kind !== nextKind) {
      kind = nextKind;
      if (nextKind === 'rest') {
        els.title.textContent = 'Descanso visual';
        els.hint.textContent = 'Aparta la vista de la pantalla. Mira algo lejano, parpadea y relaja los ojos.';
        els.countdown.hidden = false;
        els.btn.hidden = true;
      } else {
        stopTick();
        els.countdown.hidden = true;
        els.btn.hidden = false;
        if (nextKind === 'onboarding') {
          els.title.textContent = 'Antes de navegar, completa tu rutina de inicio del día';
          els.hint.textContent = 'Configura tu hora de cierre, escucha tu audio de ayer y elige tu mensaje de hoy.';
          els.btn.textContent = 'Ir a la rutina de inicio';
        } else {
          els.title.textContent = 'El día terminó. Es hora de dormir.';
          els.hint.textContent = 'Si de verdad necesitas el navegador ahora, tendrás que completar el cuestionario de desbloqueo.';
          els.btn.textContent = 'Ir al cuestionario de desbloqueo';
        }
      }
      setImportant(host, 'display', 'block');
      lockPage();
    }
    if (kind === 'rest') startTick(); // restUntil pudo cambiar
  }

  function hide() {
    if (kind === 'none') return;
    kind = 'none';
    lastText = '';
    stopTick();
    if (host) setImportant(host, 'display', 'none');
    unlockPage();
  }

  // Coincidencia de dominio (igual o subdominio). Local porque los content
  // scripts no pueden importar módulos ES; refleja hostMatches de common/state.js.
  function normalizeDomain(raw) {
    let d = String(raw || '').trim().toLowerCase();
    if (!d) return '';
    d = d.replace(/^[a-z]+:\/\//, '').split('/')[0].split('?')[0].split('#')[0].split(':')[0];
    return d.replace(/^www\./, '').trim();
  }
  function hostMatches(hostname, list) {
    const h = String(hostname || '').toLowerCase().replace(/^www\./, '');
    if (!h || !Array.isArray(list)) return false;
    return list.some((raw) => {
      const d = normalizeDomain(raw);
      return d && (h === d || h.endsWith('.' + d));
    });
  }
  function isProductiveHost() {
    return hostMatches(location.hostname, settings.productiveSites);
  }

  function render(next) {
    if (destroyed) return;
    state = next || {};
    if (state.restUntil && state.restUntil > Date.now()) {
      // Lista blanca: los sitios "productivos" no se tapan durante el descanso
      // visual (p. ej. Google Calendar), para poder organizar el día en la pausa.
      if (isProductiveHost()) hide();
      else show('rest');
    } else if (state.mode === 'onboarding') {
      show('onboarding');
    } else if (state.mode === 'night-locked') {
      show('night');
    } else {
      hide();
    }
  }

  // ---- Ciclo de vida ----

  function onStorageChanged(changes, area) {
    if (area !== 'local') return;
    if (!alive()) { destroy(); return; }
    if (changes.settings) settings = changes.settings.newValue || {};
    if (changes.state) render(changes.state.newValue);
    else if (changes.settings) render(state); // aplicar/quitar la lista blanca en vivo
  }

  function destroy() {
    if (destroyed) return;
    hide(); // devuelve el scroll y quita los bloqueos
    destroyed = true;
    ac.abort();
    try { chrome.storage.onChanged.removeListener(onStorageChanged); } catch (_) { /* contexto inválido */ }
    if (host) host.remove();
    host = null;
    els = null;
    if (window.__ghOverlay === api) window.__ghOverlay = undefined;
  }

  const api = { destroy };
  window.__ghOverlay = api;
  document.addEventListener(TAKEOVER_EVENT, destroy, { signal: ac.signal });
  document.addEventListener('visibilitychange', () => {
    if (!alive()) { destroy(); return; }
    if (kind !== 'rest') return;
    if (document.hidden) stopTick();
    else startTick();
  }, { signal: ac.signal });

  try {
    chrome.storage.onChanged.addListener(onStorageChanged);
    // Se lee el estado de inmediato (document_start), sin esperar a que cargue
    // la página: si hay descanso, la pantalla aparece antes que el contenido.
    chrome.storage.local.get(['state', 'settings']).then(({ state: st, settings: se }) => {
      settings = se || {};
      render(st);
    }).catch(() => {});
  } catch (_) {
    destroy();
  }
})();
