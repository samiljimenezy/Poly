# POLY · Guía de usuario

POLY analiza los mercados «Up or Down» de 5 minutos de Polymarket (BTC, ETH, SOL), pronostica los próximos minutos con datos públicos y prueba sus ideas **con dinero ficticio**. No conecta billeteras, no envía órdenes reales y no promete ganancias.

## 1. Instalar o actualizar

1. Ejecuta `POLY-Setup-<versión>.exe`. Windows puede avisar porque el instalador no está firmado: «Más información» → «Ejecutar de todas formas».
2. Tus datos (cuenta ficticia, historial, Laboratorio) se conservan al actualizar. Antes de cada cambio de esquema POLY guarda una copia en `%APPDATA%\POLY\backups`.
3. También puedes actualizar desde **Ajustes → Actualizar desde archivo**.

## 2. Primeros pasos (10 minutos)

1. **Up/Down**: pulsa «Fijar capital inicial» y pon, por ejemplo, 10 USDC ficticios.
2. Elige la moneda (BTC, ETH o SOL) y el porcentaje del saldo por compra.
3. En **Cómo decide** elige la estrategia:
   - **Pronóstico 5 min** (recomendada cuando haya modelo): vigila la ventana desde el segundo 20 y compra en el primer momento en que POLY va por delante del precio de Polymarket.
   - **Sólo con ventaja**: decide a la hora fijada, sólo si hay ventaja.
   - **Comprar siempre**: sólo para comprobar que el piloto opera; pierde a la larga por la comisión.
4. Enciende el piloto. Mira «Operación en curso» y el historial.

## 3. Laboratorio (entrenar y probar con la historia)

1. Ve a **Laboratorio**. Elige monedas y días (90 días de BTC es un buen comienzo) y pulsa **Descargar y analizar**.
2. POLY baja la historia pública de Binance (aprox. 2–3 MB por día y moneda), la procesa y la borra; sólo guarda las filas de aprendizaje.
3. El resultado compara, en días que el modelo no vio:
   - el **modelo base** (sólo distancia al precio a superar),
   - el **modelo que aprende** (impulso, flujo de compras, otras monedas, futuros),
   - el azar y el «impulso».
4. **Veredicto**: verde = hay señal; rojo = no hay ventaja; gris = sin conclusión. Las ganancias simuladas usan precios supuestos (no hay libro histórico de Polymarket).
5. El modelo entrenado queda activo para el pronóstico en vivo y se reentrena solo cada día.

## 4. Recolector en vivo

En **Laboratorio → Recolector en vivo**:
- Cada fuente tiene un punto: verde (datos frescos), amarillo (retrasada), rojo (sin datos), gris (apagado).
- Opciones: seguir en la bandeja al cerrar la ventana, evitar la suspensión y abrir POLY al iniciar Windows.
- Cuantas más horas esté POLY abierto, más datos propios tendrá (con el resultado oficial de Polymarket).
- **Modo noticia**: se activa con muchos titulares de cripto o un movimiento brusco; el piloto pide el doble de ventaja.
- **Calendario**: en eventos económicos de EE. UU. de impacto alto, el piloto no compra.

## 5. Pronóstico y marcador

- **Pronóstico 5 min** muestra lo que espera POLY, lo que dice Polymarket y la diferencia en puntos, con las razones y el precio esperado al cierre.
- **Marcador POLY contra Polymarket**: compara los aciertos de POLY con los del precio de Polymarket en el mismo segundo. Da veredicto con 1000 casos.

## 6. Modelos avanzados (opcional)

Un modelo ya entrenado por Amazon (Chronos) como segunda opinión. Corre sólo en tu equipo.
1. Instala Python 3.10+ (marca «Add python.exe to PATH»).
2. Laboratorio → **Modelos avanzados** → «Abrir carpeta del complemento» → doble clic en `instalar.bat` (descarga unos 300–500 MB una vez).
3. Ejecuta `%LOCALAPPDATA%\POLY-modelos\iniciar.bat` y deja esa ventana abierta.
4. POLY decide con datos si este modelo aporta. Si no mejora los pronósticos, queda apagado.

## 7. Torneo de pilotos

Cinco estrategias, cada una con 10 USDC ficticios propios, en las mismas ventanas: A siempre, B favorito de Polymarket, C pronóstico, D pronóstico + modelo avanzado, E cazador de libro atrasado. El semáforo se pone verde sólo si un piloto gana de forma sostenida con al menos 300 compras.

## 8. Veredicto (1.0.0)

La pantalla **Veredicto** junta todo y dice si POLY va por delante de Polymarket, con la lista de condiciones:
- 2000 ventanas en vivo,
- 300 compras del mejor piloto,
- 14 días seguidos sin errores graves.

Si ninguna estrategia gana, la recomendación es dejar el piloto en observación: pronostica y mide, sin comprar.

## 9. Si algo falla

- Una fuente en rojo: espera unos minutos (se reintenta sola). Si sigue, revisa tu conexión y manda el archivo `%APPDATA%\POLY\logs\poly.log`.
- «No se pudo abrir la base de datos»: POLY ofrece restaurar una copia; el archivo dañado nunca se borra.
- El pronóstico dice «Reuniendo la última hora de precios»: es normal durante el primer minuto tras abrir POLY.

## 10. Exportar tus datos

En **Ajustes** puedes exportar:
- todo (JSON),
- las señales en vivo (CSV),
- el torneo (CSV).

En el **Laboratorio** puedes exportar cada análisis.
