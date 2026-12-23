// Interfaz reutilizable de la colección de audios (rutina de inicio y página
// "Mi colección"). Todo se construye con createElement/textContent: los
// títulos que escribe el usuario nunca se interpretan como HTML.
// Cada lista usa UN listener delegado y UN reproductor compartido, así que
// volver a pintarla no duplica listeners ni deja audios en memoria.

import {
  listLibrary, addToLibrary, updateLibraryItem, deleteLibraryItem,
  normalizeMusic, TITLE_MAX, TAG_MAX
} from './audio-db.js';
import { setBlobSource, releaseAudio, getBlobDuration, formatClock } from './media.js';
import { attachMusic, getMusicFolderInfo, ensureMusicPermission, musicLabel } from './music.js';

export const TAG_SUGGESTIONS = ['Bitácora', 'Recuerdo', 'Motivacional'];
const TAG_LIST_ID = 'gh-tag-suggestions';

// ---- Formato ----

export function formatDayKey(dayKey) {
  if (!dayKey) return '';
  const [y, m, d] = dayKey.split('-').map(Number);
  return new Date(y, m - 1, d).toLocaleDateString('es', { weekday: 'long', day: 'numeric', month: 'long' });
}

function formatDate(ts) {
  return new Date(ts).toLocaleDateString('es', { day: 'numeric', month: 'short', year: 'numeric' });
}

export function defaultTitle(dayKey) {
  return dayKey ? `Mensaje del ${formatDayKey(dayKey)}` : `Audio del ${formatDate(Date.now())}`;
}

export function displayTitle(item) {
  return (item && item.title) || defaultTitle(item && (item.sourceDayKey || item.dayKey));
}

// ---- Construcción de elementos ----

function el(tag, props = {}, ...children) {
  const { attrs, dataset, ...rest } = props;
  const node = Object.assign(document.createElement(tag), rest);
  if (attrs) for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, v);
  if (dataset) Object.assign(node.dataset, dataset);
  node.append(...children.filter((c) => c != null && c !== false));
  return node;
}

function actionButton(action, text, className = 'secondary small') {
  return el('button', { type: 'button', className, textContent: text, dataset: { action } });
}

function field(labelText, control) {
  return el('label', { className: 'gh-field' }, el('span', { className: 'gh-field-label', textContent: labelText }), control);
}

function ensureTagDatalist() {
  if (!document.getElementById(TAG_LIST_ID)) {
    const list = el('datalist', { id: TAG_LIST_ID });
    TAG_SUGGESTIONS.forEach((t) => list.append(el('option', { value: t })));
    document.body.append(list);
  }
  return TAG_LIST_ID;
}

function titleInput(value, placeholder) {
  return el('input', { type: 'text', className: 'gh-input', maxLength: TITLE_MAX, value: value || '', placeholder });
}

function tagInput(value) {
  return el('input', {
    type: 'text', className: 'gh-input', maxLength: TAG_MAX, value: value || '',
    placeholder: 'Bitácora, Recuerdo, Motivacional… (opcional)',
    attrs: { list: ensureTagDatalist() }
  });
}

// ---- Carpeta de música (caché por página) ----

let folderPromise = null;
export function loadFolderInfo(force = false) {
  if (force || !folderPromise) {
    folderPromise = getMusicFolderInfo().catch(() => ({ status: 'none', name: '', files: [] }));
  }
  return folderPromise;
}

function musicSelect(value, folder) {
  const select = el('select', { className: 'gh-input' });
  const add = (val, label) => select.append(el('option', { value: val, textContent: label }));
  add('none', 'Sin música');
  add('generated', '🎶 Melodía de la extensión');
  const files = (folder && folder.files) || [];
  files.forEach((f) => add('file:' + f, '🎵 ' + f));
  const v = normalizeMusic(value);
  if (v.startsWith('file:') && !files.includes(v.slice(5))) add(v, `🎵 ${v.slice(5)} (no disponible ahora)`);
  select.value = v;
  return select;
}

// ---- Reproductor compartido ----

function createPlayer() {
  const label = el('div', { className: 'gh-player-label' });
  const audio = el('audio', { controls: true });
  const wrap = el('div', { className: 'gh-player', hidden: true }, label, audio);
  let disposeMusic = () => {};
  let currentKey = null;

  return {
    wrap,
    get currentKey() { return currentKey; },
    async play(key, blob, music, title) {
      // Una canción de la carpeta puede necesitar permiso: se pide en este clic.
      if (normalizeMusic(music).startsWith('file:')) {
        try { await ensureMusicPermission(); } catch (_) { /* usará la melodía generada */ }
      }
      disposeMusic();
      setBlobSource(audio, blob); // libera la URL del audio anterior
      disposeMusic = attachMusic(audio, music);
      currentKey = key;
      label.textContent = `▶️ ${title}`;
      wrap.hidden = false;
      try { await audio.play(); } catch (_) { /* el usuario puede pulsar play */ }
    },
    release() {
      disposeMusic();
      disposeMusic = () => {};
      releaseAudio(audio);
      currentKey = null;
      wrap.hidden = true;
    }
  };
}

// ---- Lista de la colección ----

const instances = new WeakMap();

// mode: 'listen' (solo escuchar) | 'reuse' (escuchar + usar como mensaje de hoy)
//     | 'manage' (escuchar + editar + borrar)
export function renderLibraryList(container, { mode = 'listen', onReuse, onChange, emptyText } = {}) {
  if (instances.has(container)) instances.get(container).destroy();

  const ac = new AbortController();
  const player = createPlayer();
  const status = el('p', { className: 'muted' });
  const listEl = el('ul', { className: 'gh-list' });
  container.replaceChildren(player.wrap, status, listEl);

  let items = new Map();
  let selectedId = null;
  const editors = new WeakMap();

  function metaText(item) {
    return [
      formatDate(item.createdAt),
      item.durationSec ? formatClock(item.durationSec * 1000) : null,
      normalizeMusic(item.music) !== 'none' ? '🎶 ' + musicLabel(item.music) : null
    ].filter(Boolean).join(' · ');
  }

  function renderItem(item) {
    const li = el('li', { className: 'gh-item' + (item.id === selectedId ? ' selected' : ''), dataset: { id: String(item.id) } });
    const info = el('div', { className: 'gh-item-info' },
      el('div', { className: 'gh-item-title', textContent: displayTitle(item) }),
      el('div', { className: 'gh-item-meta' },
        item.tag ? el('span', { className: 'gh-tag', textContent: item.tag }) : null,
        el('span', { textContent: metaText(item) })
      )
    );
    const actions = el('div', { className: 'gh-item-actions' }, actionButton('play', '▶️ Escuchar'));
    if (mode === 'reuse') {
      actions.append(item.id === selectedId
        ? actionButton('reuse', '✓ Elegido', 'small')
        : actionButton('reuse', 'Usar como mensaje de hoy', 'small'));
    }
    if (mode === 'manage') actions.append(actionButton('edit', '✏️ Editar'), actionButton('delete', '🗑️ Borrar'));
    li.append(info, actions);
    return li;
  }

  function paint() {
    const list = [...items.values()];
    listEl.replaceChildren(...list.map(renderItem));
    status.textContent = list.length ? '' : (emptyText || 'Tu colección está vacía. Guarda un audio con ⭐ para verlo aquí.');
  }

  async function refresh() {
    let list = [];
    try {
      list = await listLibrary();
    } catch (_) {
      status.textContent = 'No se pudo cargar tu colección.';
      return [];
    }
    items = new Map(list.map((it) => [it.id, it]));
    if (player.currentKey != null && !items.has(player.currentKey)) player.release();
    if (selectedId != null && !items.has(selectedId)) selectedId = null;
    paint();
    if (onChange) onChange(list);
    return list;
  }

  async function openEditor(li, item) {
    const folder = await loadFolderInfo();
    const tIn = titleInput(item.title, defaultTitle(item.sourceDayKey));
    const gIn = tagInput(item.tag);
    const mSel = musicSelect(item.music, folder);
    editors.set(li, { tIn, gIn, mSel });
    li.replaceChildren(el('div', { className: 'gh-edit' },
      field('Título', tIn),
      field('Etiqueta', gIn),
      field('Música de fondo', mSel),
      el('div', { className: 'row' },
        actionButton('save-edit', 'Guardar cambios', 'small'),
        actionButton('cancel-edit', 'Cancelar'))
    ));
    tIn.focus();
  }

  container.addEventListener('click', async (e) => {
    const button = e.target.closest('button[data-action]');
    if (!button || !listEl.contains(button)) return;
    const li = button.closest('li[data-id]');
    const id = li ? Number(li.dataset.id) : null;
    const item = id != null ? items.get(id) : null;
    if (!item) return;

    switch (button.dataset.action) {
      case 'play':
        await player.play(id, item.blob, item.music, displayTitle(item));
        break;
      case 'reuse':
        selectedId = id;
        paint();
        if (onReuse) onReuse(item);
        break;
      case 'edit':
        await openEditor(li, item);
        break;
      case 'cancel-edit':
        li.replaceWith(renderItem(item));
        break;
      case 'save-edit': {
        const ed = editors.get(li);
        if (!ed) return;
        button.disabled = true;
        try {
          await updateLibraryItem(id, {
            title: ed.tIn.value.trim() || defaultTitle(item.sourceDayKey),
            tag: ed.gIn.value,
            music: ed.mSel.value
          });
          await refresh();
        } catch (_) {
          button.disabled = false;
        }
        break;
      }
      case 'delete': {
        const ok = window.confirm(`¿Borrar “${displayTitle(item)}” de tu colección? No se puede deshacer.`);
        if (!ok) return;
        if (player.currentKey === id) player.release();
        await deleteLibraryItem(id);
        await refresh();
        break;
      }
    }
  }, { signal: ac.signal });

  const api = {
    refresh,
    clearSelection() { selectedId = null; paint(); },
    destroy() {
      ac.abort();
      player.release();
      instances.delete(container);
    }
  };
  instances.set(container, api);
  refresh();
  return api;
}

// ---- Formulario "Guardar en mi colección" ----

export function renderSaveForm(container, opts) {
  const { blob, sourceDayKey, durationSec, alreadySaved, onSaved } = opts;
  if (alreadySaved) {
    container.replaceChildren(el('p', { className: 'ok small', textContent: '✓ Este audio ya está en tu colección.' }));
    return;
  }

  const openBtn = el('button', { type: 'button', className: 'secondary', textContent: '⭐ Guardar en mi colección' });
  container.replaceChildren(openBtn);

  openBtn.addEventListener('click', async () => {
    openBtn.disabled = true;
    const folder = await loadFolderInfo();
    const tIn = titleInput('', defaultTitle(sourceDayKey));
    const gIn = tagInput('');
    const mSel = musicSelect('generated', folder);
    const saveBtn = el('button', { type: 'button', textContent: 'Guardar' });
    const cancelBtn = el('button', { type: 'button', className: 'secondary', textContent: 'Cancelar' });
    const error = el('div', { className: 'error' });
    const hint = folder.status === 'none'
      ? el('p', { className: 'muted small', textContent: 'Consejo: en “🎧 Mi colección” (icono de la extensión) puedes elegir una carpeta con tu propia música.' })
      : null;

    container.replaceChildren(el('div', { className: 'gh-edit' },
      field('Título (opcional)', tIn),
      field('Etiqueta (opcional)', gIn),
      field('Música de fondo', mSel),
      hint,
      el('div', { className: 'row' }, saveBtn, cancelBtn),
      error
    ));
    tIn.focus();

    cancelBtn.addEventListener('click', () => renderSaveForm(container, opts), { once: true });
    saveBtn.addEventListener('click', async () => {
      saveBtn.disabled = true;
      cancelBtn.disabled = true;
      error.textContent = '';
      try {
        const dur = durationSec || await getBlobDuration(blob);
        const item = await addToLibrary({
          blob,
          title: tIn.value.trim() || defaultTitle(sourceDayKey),
          tag: gIn.value,
          music: mSel.value,
          sourceDayKey,
          durationSec: dur
        });
        container.replaceChildren(el('p', { className: 'ok', textContent: `✓ Guardado en tu colección como “${displayTitle(item)}”.` }));
        if (onSaved) onSaved(item);
      } catch (e) {
        error.textContent = 'No se pudo guardar. Intenta de nuevo.';
        saveBtn.disabled = false;
        cancelBtn.disabled = false;
      }
    });
  }, { once: true });
}

// ---- Audios recientes (temporales, se borran solos) ----

export function renderRecentList(container, records, { savedDayKeys = new Set(), onSaved } = {}) {
  if (instances.has(container)) instances.get(container).destroy();

  const ac = new AbortController();
  const player = createPlayer();
  const listEl = el('ul', { className: 'gh-list' });
  const byDay = new Map(records.map((r) => [r.dayKey, r]));

  listEl.append(...records.map((rec) => {
    const saveArea = el('div', { className: 'gh-save-area' });
    renderSaveForm(saveArea, {
      blob: rec.blob,
      sourceDayKey: rec.dayKey,
      durationSec: rec.durationSec,
      alreadySaved: rec.fromLibraryId != null || savedDayKeys.has(rec.dayKey),
      onSaved
    });
    return el('li', { className: 'gh-item', dataset: { day: rec.dayKey } },
      el('div', { className: 'gh-item-info' },
        el('div', { className: 'gh-item-title', textContent: rec.title ? `${rec.title}` : `📅 ${formatDayKey(rec.dayKey)}` }),
        el('div', { className: 'gh-item-meta', textContent: rec.title ? formatDayKey(rec.dayKey) : 'Se borra solo en unos días si no lo guardas' })
      ),
      el('div', { className: 'gh-item-actions' }, actionButton('play', '▶️ Escuchar')),
      saveArea
    );
  }));
  container.replaceChildren(player.wrap, listEl);

  container.addEventListener('click', (e) => {
    const button = e.target.closest('button[data-action="play"]');
    if (!button || !listEl.contains(button)) return;
    const rec = byDay.get(button.closest('li[data-day]').dataset.day);
    if (rec) player.play(rec.dayKey, rec.blob, rec.music, rec.title || formatDayKey(rec.dayKey));
  }, { signal: ac.signal });

  const api = {
    destroy() {
      ac.abort();
      player.release();
      instances.delete(container);
    }
  };
  instances.set(container, api);
  return api;
}
