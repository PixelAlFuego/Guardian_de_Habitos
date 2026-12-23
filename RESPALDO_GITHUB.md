# Respaldo en GitHub (23/12/2026)

| Carpeta local (en `C:\Users\USUARIO`) | Versión | Rama en GitHub | ¿Se puede borrar la carpeta local? |
|---|---|---|---|
| `Extencion productivo` | v1.1.0, la actual | `main` | **No.** Es la copia de trabajo |
| `Extencion productivo - respaldo 2026-12-07` | v1.0.1, antigua | `respaldo/extension-v1.0.1-antigua` | Sí |
| `Extencion productivo.zip` (15/07/2026) | v1.0.0, la original | `respaldo/extension-v1.0.0-original` | Sí |
| `Extencion productivo - pruebas` | Pruebas automáticas de la v1.1.0 | `pruebas/extension-v1.1.0` | Sí, pero consérvala si vas a seguir desarrollando |

- Cada rama lleva además un `.gitignore` que no estaba en las carpetas originales.
- Los audios grabados y los datos de uso se guardan en el navegador, no en estas carpetas. **No están en este respaldo.**
- Antes de borrar una carpeta, comprueba en `chrome://extensions` que la extensión no esté cargada desde ella.

## Recuperar una versión

```bash
git clone https://github.com/PixelAlFuego/Guardi-n-de-H-bitos.git
cd Guardi-n-de-H-bitos
git switch respaldo/extension-v1.0.1-antigua
```
