## POLY 0.7.0 (beta)

Datos reales de Polymarket con dinero **ficticio**.

### Qué cambió desde la 0.6.0
- **Modelo corregido:** la versión anterior comparaba el precio de Binance con el de Chainlink sin descontar su diferencia y predecía Up mucho más de lo debido. También cuenta bien el último minuto.
- **Backtest corregido:** usaba precios atrasados y podía ver el resultado antes de tiempo, lo que inventaba ganancias. Reconstruye los datasets Up/Down anteriores.
- **Compra automática de último minuto** (ficticia): compra solo si se cumplen a la vez probabilidad, ventaja tras comisión y oferta suficiente.
- **Frenos:** el piloto se detiene por pérdida diaria o por pérdidas seguidas.
- **Pantalla «Medición»:** comprueba con reglas fijas y precios reales si POLY gana más que comprar siempre el favorito.
- **«Mercado dice» corregido** cuando nadie vende uno de los lados.

### Lo que hay que saber
- **No hay ventaja demostrada.** En 26 minutos de prueba en vivo la cuenta ficticia pasó de 1000 a 975,16 USDC: sirve para encontrar fallos, no para juzgar el modelo.
- Cerca del cierre muchas veces nadie vende el lado probable. Al último minuto el piloto puede pasar rondas enteras sin comprar.
- La medición necesita unas 2000 rondas (unos 7 días con POLY abierto) antes de dar un veredicto.

### Instalar
1. Descarga `POLY-Setup-0.7.0.exe` y ejecútalo. No está firmado: si Windows muestra SmartScreen, pulsa «Más información» → «Ejecutar de todas formas».
2. Se conservan tus datos y tu configuración. Para probar el piloto nuevo elige el modo «Último minuto» en sus ajustes.
3. Desde la 0.6.0 también puedes usar **Ajustes → Actualizar desde un archivo**, con `SHA256SUMS.txt` en la misma carpeta.

### Para seguir programando
El código está en la rama `fix/modelo-updown`. Los motivos de cada cambio están en `docs/DECISIONES.md` (D25 a D27) y el estado en `docs/ESTADO.md`.

> POLY no ejecuta órdenes reales, no conecta billeteras ni guarda claves privadas, y no promete ganancias.
