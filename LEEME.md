# Pruebas de "Guardián de Hábitos"

Pruebas automáticas de la extensión (carpeta `C:\Users\USUARIO\Extencion productivo`).
No forman parte de la extensión: no hace falta tocarlas para usarla.

Requisitos: Node.js y Chrome o Edge instalados.

## Cómo correrlas (desde esta carpeta)

```bash
# 1) Revisar que todos los import/export entre archivos coincidan
node check-imports.cjs "C:/Users/USUARIO/Extencion productivo"

# 2) 114 pruebas en Chrome sin ventana (micrófono simulado)
node tests/run-tests.cjs "C:/Users/USUARIO/Extencion productivo" "C:/Program Files/Google/Chrome/Application/chrome.exe"

# 3) Carga la extensión REAL y revisa instalación, rutina, icono y descanso
node tests/live-load.cjs "C:/Users/USUARIO/Extencion productivo" "C:/Program Files/Google/Chrome/Application/chrome.exe"
node tests/live-load.cjs "C:/Users/USUARIO/Extencion productivo" "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe"
```

Resultado esperado: `114 correctas, 0 fallidas` y `Todo correcto en la extensión real.`

## Notas
- Entre las 22:32 y las 5:00 la extensión recién instalada entra en bloqueo nocturno;
  las pruebas lo detectan y revisan el cuestionario en vez de la rutina.
- Chrome/Edge 158 ignoran `--load-extension`; `live-load.cjs` usa CDP
  (`Extensions.loadUnpacked` con `--remote-debugging-pipe --enable-unsafe-extension-debugging`).
- Los perfiles temporales (`chrome-profile`, `live-profile`) se pueden borrar sin problema.
- No cubren: el micrófono real ni elegir una carpeta de música (requieren clics del usuario).
