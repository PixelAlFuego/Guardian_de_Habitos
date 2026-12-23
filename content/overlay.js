// Content script: pantalla de bloqueo inyectada en todas las páginas web.
// Tres estados posibles, leídos de chrome.storage.local (clave "state"):
//  - restUntil > ahora        → descanso visual: pantalla negra con cuenta regresiva
//  - mode "onboarding"        → invita a completar la rutina de inicio
//  - mode "night-locked"      → invita al cuestionario de desbloqueo nocturno
(() => {
  'use strict';
  // Evita doble inicialización si la pestaña recibe el script por el manifest y
  // por inyección programática (chrome.scripting) desde el service worker.
  if (window.__ghOverlayLoaded) return;
  window.__ghOverlayLoaded = true;

  let state = {};
  let settings = {};
  let overlay = null;
  let countdownEl = null;
  let titleEl = null;
  let hintEl = null;
  let btnEl = null;
  let interval = null;
  let active = false;

  function ensureOverlay() {
    if (overlay) return;
    overlay = document.createElement('div');
    overlay.id = 'gh-overlay';

    titleEl = document.createElement('div');
    titleEl.className = 'gh-title';

    countdownEl = document.createElement('div');
    countdownEl.className = 'gh-countdown';

    hintEl = document.createElement('div');
    hintEl.className = 'gh-hint';

    btnEl = document.createElement('button');
    btnEl.className = 'gh-btn';
    btnEl.addEventListener('click', () => {
      chrome.runtime.sendMessage({ type: 'OPEN_LOCK_PAGE' });
    });

    overlay.append(titleEl, countdownEl, hintEl, btnEl);
    (document.body || document.documentElement).appendChild(overlay);
  }

  function blockEvent(e) {
    if (!active) return;
    // Deja pasar los eventos originados dentro del propio overlay (el botón).
    if (overlay && e.composedPath && e.composedPath().includes(overlay)) return;
    e.preventDefault();
    e.stopPropagation();
  }

  ['keydown', 'keyup', 'keypress', 'wheel', 'touchmove'].forEach((ev) => {
    window.addEventListener(ev, blockEvent, { capture: true, passive: false });
  });

  function show(kind) {
    ensureOverlay();
    active = true;
    overlay.classList.add('gh-visible');
    document.documentElement.style.setProperty('overflow', 'hidden', 'important');

    if (kind === 'rest') {
      titleEl.textContent = 'Descanso visual';
      hintEl.textContent = 'Aparta la vista de la pantalla. Mira algo lejano, parpadea y relaja los ojos.';
      countdownEl.style.display = '';
      btnEl.style.display = 'none';
      startCountdown();
    } else {
      stopCountdown();
      countdownEl.style.display = 'none';
      btnEl.style.display = '';
      if (kind === 'onboarding') {
        titleEl.textContent = 'Antes de navegar, completa tu rutina de inicio del día';
        hintEl.textContent = 'Configura tu hora de cierre, escucha tu audio de ayer y graba tus objetivos de hoy.';
        btnEl.textContent = 'Ir a la rutina de inicio';
      } else {
        titleEl.textContent = 'El día terminó. Es hora de dormir.';
        hintEl.textContent = 'Si de verdad necesitas el navegador ahora, tendrás que completar el cuestionario de desbloqueo.';
        btnEl.textContent = 'Ir al cuestionario de desbloqueo';
      }
    }
  }

  function hide() {
    active = false;
    stopCountdown();
    if (overlay) overlay.classList.remove('gh-visible');
    document.documentElement.style.removeProperty('overflow');
  }

  function startCountdown() {
    stopCountdown();
    const tick = () => {
      const remaining = (state.restUntil || 0) - Date.now();
      if (remaining <= 0) {
        // No esperar a la alarma del service worker: al llegar a cero se libera.
        render({ ...state, restUntil: 0 });
        return;
      }
      const totalSecs = Math.ceil(remaining / 1000);
      const mm = String(Math.floor(totalSecs / 60)).padStart(2, '0');
      const ss = String(totalSecs % 60).padStart(2, '0');
      countdownEl.textContent = `${mm}:${ss}`;
    };
    tick();
    interval = setInterval(tick, 250);
  }

  function stopCountdown() {
    if (interval) {
      clearInterval(interval);
      interval = null;
    }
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
    const host = String(hostname || '').toLowerCase().replace(/^www\./, '');
    if (!host || !Array.isArray(list)) return false;
    return list.some((raw) => {
      const d = normalizeDomain(raw);
      return d && (host === d || host.endsWith('.' + d));
    });
  }
  function isProductiveHost() {
    return hostMatches(location.hostname, settings.productiveSites);
  }

  function render(next) {
    state = next || {};
    const now = Date.now();
    if (state.restUntil && state.restUntil > now) {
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

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'local') return;
    if (changes.settings) settings = changes.settings.newValue || {};
    if (changes.state) render(changes.state.newValue);
    else if (changes.settings) render(state); // aplicar/quitar la lista blanca en vivo
  });

  function init() {
    chrome.storage.local.get(['state', 'settings']).then(({ state: st, settings: se }) => {
      settings = se || {};
      render(st);
    });
  }

  // document_start: el <body> puede no existir todavía.
  if (document.body) {
    init();
  } else {
    document.addEventListener('DOMContentLoaded', init, { once: true });
  }
})();
