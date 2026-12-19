## POLY 0.19.0 · POLY 24/7 en un servidor

- Paquete para servidores Linux arm64 (Oracle Cloud Ampere A1 «Always Free»): `POLY-0.19.0-linux-arm64.tar.gz`, partido en dos.
- Modo servidor (`--servidor`): sin bandeja, ventana a pantalla completa en la pantalla virtual y cierre ordenado con SIGTERM.
- Script `tools/servidor/poly-servidor.sh`: instala POLY con pantalla virtual, visor web (sólo 127.0.0.1) y túnel de Cloudflare; comprueba las huellas; servicios que arrancan solos.
- Corrección: «Salir» desde la bandeja (y el cierre con SIGTERM) ahora guarda la base antes de cerrar; antes se perdían los cambios de los últimos segundos.
- Guía: `GUIA_SERVIDOR.md` (crear la máquina en Oracle, túnel y Access de Cloudflare, instalación).

Windows: descarga `POLY-Setup-0.19.0.exe.part1`, `.part2` y `UNIR.cmd` en una carpeta y haz doble clic en `UNIR.cmd`.
SHA-256 del instalador: `54bcf10cf1de10188c2a649f73c1baed92c26abe02ed05210dcff895aa410e47`
SHA-256 del paquete de servidor: `5ff72d3e997f2c7d24ba11b1e1459ece061872cac69b6a0c8781197e579547ed`

> Sólo análisis y dinero **ficticio**: POLY no ejecuta órdenes reales, no conecta billeteras ni guarda claves privadas, y no promete ganancias.
