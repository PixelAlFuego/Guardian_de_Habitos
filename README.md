# Guardián de Hábitos — Extensión de Chrome (Manifest V3)

Extensión para cuidar la salud visual, la higiene del sueño y la planificación
diaria mediante temporizadores, bloqueo de pestañas y audios grabados por el
propio usuario.

## Reglas del sistema

- **Día lógico**: empieza a las **5:00 A.M.** Todo el estado diario se reinicia
  a esa hora, no a medianoche.
- **Hora de Cierre**: la eliges cada mañana en la rutina de inicio. Si no la
  configuras, el valor por defecto es **10:30 P.M.**

## Módulos

### A — Rutina de inicio (obligatoria)
Al empezar un nuevo día, toda pestaña te redirige a la página de rutina hasta
completarla:
1. Configurar la hora de cierre del día.
2. Escuchar el audio grabado el día anterior. Si te gusta, pulsa
   **⭐ Guardar en mi colección** y ponle título, etiqueta (Bitácora, Recuerdo,
   Motivacional o la que quieras) y música de fondo.
3. Elegir el mensaje de hoy: **grabar uno nuevo** (máximo 2 minutos) o **usar
   uno de tu colección**. Se reproducirá al cierre y a la mañana siguiente.

Al terminar, se abre automáticamente **Google Calendar**.

### Colección de audios
- **Permanente**: los audios guardados con ⭐ nunca se borran solos. Se
  gestionan en **🎧 Mi colección** (botón en la ventanita del icono):
  escuchar, renombrar, cambiar etiqueta o música, y borrar.
- **Temporal**: los audios diarios que no guardas se eliminan solos; solo se
  conservan los **3 más recientes** como margen de error (en el paso 2 aparecen
  en "Audios recientes" y aún puedes guardarlos).
- **Música de fondo**: "Melodía de la extensión" (generada al momento, no ocupa
  espacio) o una canción de una **carpeta tuya** que eliges en Mi colección.
  Las canciones no se copian; si la carpeta deja de estar disponible se usa la
  melodía de la extensión.
- Todo se guarda en **IndexedDB** (no en `chrome.storage`), que es lo adecuado
  para archivos de audio.

### B — Descanso visual (ciclo 25/5)
Tras 25 minutos de navegación (tiempo corrido), una pantalla negra cubre todas
las pestañas web durante 5 minutos, mostrando solo una cuenta regresiva. Al
llegar a cero, el ciclo se reinicia.

### C — Cierre nocturno y anti-insomnio
- **9:30 P.M.**: se abre Google Calendar para planificar el día siguiente.
- **Hora de Cierre**: se reproduce el audio de la mañana y se cierran todas
  las ventanas de Chrome.
- Si reabres el navegador después del cierre, deberás completar un
  **cuestionario largo y tedioso** (transcripciones exactas sin poder pegar,
  reflexiones de 300+ caracteres y esperas obligatorias) para desbloquearlo.
  El desbloqueo dura hasta las 5:00 A.M.

## Instalación

1. Abre `chrome://extensions` y activa el **Modo de desarrollador**.
2. Pulsa **"Cargar descomprimida"** y selecciona esta carpeta.
3. La primera vez que grabes un audio, Chrome pedirá permiso de micrófono:
   acéptalo (queda guardado para siempre).

## Modo de prueba (DEBUG)

En `common/state.js`, cambia `DEBUG` a `true` y recarga la extensión en
`chrome://extensions`. Los tiempos se acortan:

| Parámetro              | Normal  | DEBUG  |
|------------------------|---------|--------|
| Navegación libre       | 25 min  | 1 min  |
| Descanso visual        | 5 min   | 30 s   |
| Espera del cuestionario| 60 s    | 5 s    |
| Grabación máxima       | 2 min   | 20 s   |

Para reiniciar el estado durante pruebas: en `chrome://extensions` →
"service worker" (inspeccionar) → consola →
`chrome.storage.local.clear()` y recarga la extensión.

## Limitaciones conocidas (por diseño de Chrome)

- Una extensión **no puede impedir ser desactivada** desde `chrome://extensions`,
  ni bloquear el modo incógnito u otros navegadores. La fricción es psicológica,
  no un candado absoluto.
- La pantalla negra del ciclo 25/5 usa content scripts, que **no funcionan en
  páginas `chrome://`** ni en la Chrome Web Store. Los bloqueos de la rutina de
  inicio y nocturno sí redirigen cualquier pestaña web nueva.
- Las páginas internas `chrome://` (salvo la nueva pestaña) quedan exentas del
  bloqueo a propósito, como válvula de seguridad para poder administrar la
  extensión si algo falla.
- Chrome no permite "apagar" el navegador: el cierre se implementa cerrando
  todas las ventanas. Si Chrome está configurado para "continuar donde lo
  dejaste", las pestañas volverán al reabrir, pero bloqueadas.

## Estructura

```
manifest.json            Manifest V3: permisos, service worker, content script
background.js            Service worker: alarmas, estados del día, bloqueos
common/state.js          Estado global, día lógico (5 A.M.), configuración
common/audio-db.js       IndexedDB: audios diarios (últimos 3), colección y carpeta de música
common/media.js          Grabadora segura (el micrófono siempre se apaga) y URLs temporales
common/music.js          Música de fondo: melodía generada o carpeta del usuario
common/library-ui.js     Lista de la colección y formulario "Guardar en mi colección"
content/overlay.js       Pantalla negra 25/5 y avisos de bloqueo (Shadow DOM aislado)
pages/onboarding.*       Rutina de inicio (hora de cierre + audios)
pages/library.*          Página "Mi colección"
pages/closing.*          Pantalla de fin del día (audio + cierre de ventanas)
pages/questionnaire.*    Cuestionario anti-insomnio
```
