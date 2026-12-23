// Página "Mi colección": escuchar, renombrar, cambiar música o borrar los
// audios guardados, y elegir la carpeta de música propia.
import { installExclusivePlayback } from '../common/media.js';
import {
  supportsMusicFolder, pickMusicFolder, forgetMusicFolder, getMusicFolderInfo
} from '../common/music.js';
import { renderLibraryList, loadFolderInfo } from '../common/library-ui.js';

const $ = (id) => document.getElementById(id);
installExclusivePlayback();

function formatMB(bytes) {
  return (bytes / (1024 * 1024)).toFixed(1).replace('.', ',') + ' MB';
}

async function showStorage(list) {
  const total = list.reduce((sum, it) => sum + (it.size || 0), 0);
  let text = `${list.length} ${list.length === 1 ? 'audio' : 'audios'} en tu colección · ${formatMB(total)}.`;
  try {
    const { usage } = await navigator.storage.estimate();
    if (usage) text += ` Espacio total usado por la extensión: ${formatMB(usage)}.`;
  } catch (_) { /* no disponible */ }
  $('storage-info').textContent = text;
}

const list = renderLibraryList($('library-list'), { mode: 'manage', onChange: showStorage });

// ---- Carpeta de música ----

function paintFolder(info) {
  const status = $('music-status');
  $('btn-grant').hidden = info.status !== 'needs-permission';
  $('btn-clear-folder').hidden = info.status === 'none';
  $('btn-pick-folder').textContent = info.status === 'none' ? 'Elegir carpeta de música' : 'Cambiar carpeta';
  if (info.status === 'none') {
    status.textContent = 'No has elegido ninguna carpeta.';
  } else if (info.status === 'needs-permission') {
    status.textContent = `Carpeta “${info.name}”: el navegador necesita tu permiso para leerla de nuevo.`;
  } else if (info.status === 'missing') {
    status.textContent = `No se encuentra la carpeta “${info.name}” (¿se movió o borró?). Se usará la melodía de la extensión.`;
  } else {
    status.textContent = `Carpeta “${info.name}”: ${info.files.length} ${info.files.length === 1 ? 'canción' : 'canciones'}.`;
  }
}

async function reloadFolder(info) {
  paintFolder(info || await loadFolderInfo(true));
  if (info) loadFolderInfo(true);
  list.refresh(); // los selectores de música muestran las canciones nuevas
}

if (!supportsMusicFolder()) {
  $('btn-pick-folder').disabled = true;
  $('music-status').textContent = 'Este navegador no permite elegir carpetas. Puedes usar la melodía de la extensión.';
} else {
  loadFolderInfo().then(paintFolder);

  $('btn-pick-folder').addEventListener('click', async () => {
    try {
      await pickMusicFolder();
    } catch (e) {
      if (e && e.name === 'AbortError') return; // el usuario cerró el selector
      $('music-status').textContent = 'No se pudo abrir esa carpeta. Prueba con otra.';
      return;
    }
    reloadFolder();
  });

  $('btn-grant').addEventListener('click', async () => {
    const info = await getMusicFolderInfo({ request: true });
    reloadFolder(info);
  });

  $('btn-clear-folder').addEventListener('click', async () => {
    await forgetMusicFolder();
    reloadFolder();
  });
}

window.addEventListener('pagehide', () => list.destroy());
