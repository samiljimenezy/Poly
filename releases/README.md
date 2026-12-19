# Instaladores de POLY

**Desde la 0.7.0** el instalador completo está en [GitHub Releases](https://github.com/samiljimenezy/Poly/releases), sin partir. Aquí sólo quedan las notas y la huella.

## POLY 0.19.0 (`releases/0.19.0/`) · última

Windows: descarga `POLY-Setup-0.19.0.exe.part1`, `.part2` y `UNIR.cmd` en una misma carpeta y haz doble clic en `UNIR.cmd`. SHA-256 esperado: `54bcf10cf1de10188c2a649f73c1baed92c26abe02ed05210dcff895aa410e47`.
Servidor Linux arm64 (Oracle Cloud): no se baja a mano; lo instala `tools/servidor/poly-servidor.sh` (ver `docs/SERVIDOR.md`). SHA-256 del paquete: `5ff72d3e997f2c7d24ba11b1e1459ece061872cac69b6a0c8781197e579547ed`. Huellas de todo en `SHA256SUMS`.

## POLY 0.18.0 (`releases/0.18.0/`)

Partida en dos: descarga `POLY-Setup-0.18.0.exe.part1`, `.part2`, `UNIR.cmd` y `SHA256SUMS.txt` en una misma carpeta y haz doble clic en `UNIR.cmd`. SHA-256 esperado: `78f5b101ae9e0819a89956eba3f6fab8c76d54ae561e27c7067d11b37a762d88`. Notas en `releases/0.18.0/NOTAS-RELEASE.md`.

## POLY 0.17.0 (`releases/0.17.0/`) · candidata a 1.0.0

Partida en dos como la 0.6.0: descarga `POLY-Setup-0.17.0.exe.part1`, `.part2`, `UNIR.cmd` y `SHA256SUMS.txt` en una misma carpeta y haz doble clic en `UNIR.cmd`. SHA-256 esperado: `fd0dce075b7b50089e678c01d770aff8f83e7ea7155f4cac9942ec9b12e372a0`. Notas en `releases/0.17.0/NOTAS-RELEASE.md`.

## Versión 0.6.0, partida

GitHub no admite archivos de más de 100 MB y el instalador pesa ~121 MB, por eso aquí va **partido en 2 trozos**.

## POLY 0.6.0 (`releases/0.6.0/`)

1. Descarga los 4 archivos de la carpeta `0.6.0` en una misma carpeta de tu PC:
   `POLY-Setup-0.6.0.exe.part1`, `POLY-Setup-0.6.0.exe.part2`, `UNIR.cmd` y `SHA256SUMS.txt`
   (o clona el repositorio entero con `git clone https://github.com/samiljimenezy/Poly.git`).
2. Doble clic en **`UNIR.cmd`**: une las partes en `POLY-Setup-0.6.0.exe` y comprueba su SHA-256.
3. Ejecuta `POLY-Setup-0.6.0.exe`. No está firmado: si Windows muestra SmartScreen, pulsa «Más información» → «Ejecutar de todas formas».

A mano, sin el `.cmd` (cmd de Windows):

```
copy /b POLY-Setup-0.6.0.exe.part1 + POLY-Setup-0.6.0.exe.part2 POLY-Setup-0.6.0.exe
certutil -hashfile POLY-Setup-0.6.0.exe SHA256
```

SHA-256 esperado de `POLY-Setup-0.6.0.exe`: `9ec809b08e78cb6133ee273243096eb2547368e480fd0e2ece3f49a908d08ddd`
POLY.exe instalado (`%LOCALAPPDATA%\Programs\POLY\POLY.exe`): `29db21d3d8818107456c6f4e97ec7e5c3b655b9ba6a475b3ad05a14a05ba9923`

Tus datos (`%APPDATA%\POLY`) se conservan al instalar encima de una versión anterior. Desde la 0.6.0 también puedes actualizar desde POLY: **Ajustes → Actualizar desde un archivo** (con `SHA256SUMS.txt` en la misma carpeta que el Setup unido).

Las versiones anteriores (0.1.0–0.5.0) no se suben; sus hashes están en `docs/ESTADO.md`.

> Sólo análisis y dinero **ficticio**: POLY no ejecuta órdenes reales, no conecta billeteras ni guarda claves privadas, y no promete ganancias.
