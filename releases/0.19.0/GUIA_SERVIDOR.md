# POLY 24/7 en un servidor gratis (Oracle Cloud + Cloudflare)

POLY sigue siendo el mismo programa, con **dinero ficticio**. En el servidor corre en una pantalla virtual y tú lo ves desde el navegador en `https://poly.tudominio.com`. No se abre ningún puerto: la conexión sale del servidor hacia Cloudflare por un túnel.

```
Servidor Oracle (Ubuntu arm64)                                  Tu navegador
  Xvfb :1  ←  POLY --servidor                                        │
     ↑                                                               │
  x11vnc (127.0.0.1:5901) ← noVNC (127.0.0.1:6080) ← cloudflared ⇄ Cloudflare (Access: sólo tu correo)
```

## 1. Crear la máquina en Oracle Cloud (lo haces tú)

1. Crea tu cuenta en https://www.oracle.com/cloud/free/. Pide tarjeta para verificar, pero las máquinas «Always Free» no se cobran. **La región de inicio (home region) no se puede cambiar**: elige una cercana con capacidad Ampere (p. ej. São Paulo o Ashburn).
2. Menú → **Compute → Instances → Create instance**.
   - **Image**: Canonical **Ubuntu 24.04** (o 22.04).
   - **Shape**: Ampere → **VM.Standard.A1.Flex** con **2 OCPU y 12 GB** como máximo. Si pides más, Oracle desactiva las máquinas gratis.
   - **SSH keys**: «Generate a key pair» y **descarga la clave privada** (la necesitas para entrar).
   - Disco de arranque: el de 50 GB por defecto basta.
3. Si dice «Out of capacity», prueba otro «availability domain» o vuelve a intentarlo más tarde.
4. Copia la **IP pública** de la máquina.

## 2. Preparar el túnel en Cloudflare (lo haces tú, o me pides que lo haga desde tu cuenta)

1. Panel de Cloudflare → **Zero Trust** → **Networks → Tunnels** → **Create a tunnel** → tipo **Cloudflared** → nombre `poly`.
2. En «Install connector» aparece un comando con un **token** largo (`eyJ...`). Cópialo; **no lo publiques ni lo subas al repositorio**.
3. **Public hostname**: subdominio `poly`, tu dominio, servicio **HTTP** → `localhost:6080`.
4. **Access → Applications → Add an application → Self-hosted**: dominio `poly.tudominio.com`, política **Allow** con **Emails** = tu correo. Así sólo tú pasas (Cloudflare te manda un código al correo).

## 3. Instalar POLY en el servidor

Desde Windows (PowerShell), con la clave descargada:

```powershell
ssh -i C:\ruta\a\tu-clave.key ubuntu@IP_DEL_SERVIDOR
```

Ya dentro del servidor:

```bash
curl -fsSL https://raw.githubusercontent.com/samiljimenezy/Poly/main/tools/servidor/poly-servidor.sh -o poly-servidor.sh
bash poly-servidor.sh instalar
```

El script:
- instala la pantalla virtual, el visor y las bibliotecas de Electron;
- crea el usuario de sistema `poly` (POLY no corre como root y conserva el sandbox de Chromium);
- baja `releases/<versión>/POLY-<versión>-linux-arm64.tar.gz` en partes y **comprueba sus huellas SHA-256**;
- crea los servicios `poly-pantalla`, `poly`, `poly-vnc` y `poly-web`, que arrancan solos y se reinician si fallan;
- genera la **clave del visor** (anótala: se muestra una sola vez);
- te pide el **token del túnel** sin mostrarlo en pantalla e instala `cloudflared`.

Entra a `https://poly.tudominio.com/vnc.html?autoconnect=1&resize=scale`, pasa el código de Cloudflare Access y escribe la clave del visor.

## 4. Primeros pasos dentro de POLY (en el navegador)

1. **Laboratorio**: BTC, ETH y SOL · 90 días · 30 días con precios reales de Polymarket. Ahora puede tardar lo que quiera: el servidor no se apaga.
2. **Up/Down**: enciende el piloto con la estrategia que quieras probar (dinero ficticio).
3. El recolector, el torneo y el Veredicto avanzan solos día y noche.

## Comandos útiles (en el servidor)

| Comando | Para qué |
|---|---|
| `bash poly-servidor.sh estado` | servicios, versión y últimas líneas del registro |
| `bash poly-servidor.sh actualizar 0.19.1` | cambiar a otra versión publicada en `releases/` |
| `bash poly-servidor.sh reiniciar` | reiniciar POLY (guarda la base antes de cerrar) |
| `bash poly-servidor.sh clave-vnc` | nueva clave del visor |
| `bash poly-servidor.sh tunel` | instalar o cambiar el token del túnel |

Los datos de POLY quedan en `/home/poly/.config/POLY` (base, copias horarias, Laboratorio). Para llevarlos a tu PC usa **Ajustes → Exportar todo** desde el visor.

## Sin túnel (sólo para probar)

```powershell
ssh -i C:\ruta\a\tu-clave.key -L 6080:127.0.0.1:6080 ubuntu@IP_DEL_SERVIDOR
```

y abre `http://localhost:6080/vnc.html` en tu PC mientras la sesión SSH siga abierta.

## Qué no se pudo comprobar desde el entorno de desarrollo

- El paquete arm64 se compiló y su formato se comprobó, pero no se ejecutó en una máquina arm64 real.
- La misma configuración (usuario sin privilegios, sandbox, pantalla virtual, visor, modo servidor y cierre ordenado con SIGTERM) se probó con el paquete Linux x64.
- systemd, Oracle Cloud y el túnel de Cloudflare se prueban en tu servidor.
