## POLY 0.6.0

Actualización manual desde archivo: Ajustes → «Actualizar desde un archivo» busca el POLY-Setup nuevo, comprueba que sea de POLY, su versión y su SHA-256 (con SHA256SUMS.txt) y lo instala conservando tus datos.

### Instalar
1. En el repositorio va partido: descarga `POLY-Setup-0.6.0.exe.part1`, `.part2` y `UNIR.cmd`, y haz doble clic en `UNIR.cmd` (ver `releases/README.md`).
2. Ejecútalo. No está firmado: si Windows muestra SmartScreen, pulsa «Más información» → «Ejecutar de todas formas».
3. Se instala en `%LOCALAPPDATA%\Programs\POLY\POLY.exe`; tus datos quedan en `%APPDATA%\POLY` y se conservan al actualizar.

Desde la 0.6.0 también puedes actualizar desde POLY: **Ajustes → Actualizar desde un archivo** (deja `SHA256SUMS.txt` en la misma carpeta que el Setup para que compruebe la huella).

### Comprobar la huella (PowerShell)
```
Get-FileHash .\POLY-Setup-0.6.0.exe -Algorithm SHA256
```
Debe coincidir con `SHA256SUMS.txt`.

> Sólo análisis y dinero **ficticio**: POLY no ejecuta órdenes reales, no conecta billeteras ni guarda claves privadas, y no promete ganancias.
