#!/usr/bin/env bash
# POLY en un servidor Linux (Ubuntu 22.04/24.04, arm64 — p. ej. Oracle Cloud Ampere A1 «Always Free»).
#
# Qué hace: instala POLY con una pantalla virtual (Xvfb), un visor web (x11vnc + noVNC, sólo en
# 127.0.0.1) y, si le das el token, un túnel de Cloudflare para verlo en https://poly.tudominio.com.
# No abre puertos, no guarda claves en el repositorio y POLY sigue con dinero FICTICIO.
#
# Uso (como el usuario «ubuntu», con sudo):
#   bash poly-servidor.sh instalar            instala o repara todo (pide el token del túnel; Enter para omitir)
#   bash poly-servidor.sh actualizar 0.19.1   cambia a otra versión publicada en releases/<versión>
#   bash poly-servidor.sh estado              servicios, versión y últimas líneas del registro de POLY
#   bash poly-servidor.sh clave-vnc           genera una clave nueva para el visor
#   bash poly-servidor.sh tunel               instala o cambia el token del túnel de Cloudflare
#   bash poly-servidor.sh reiniciar           reinicia POLY
set -euo pipefail

VERSION_POR_DEFECTO="0.19.0"
REPO_RAW="${POLY_REPO_RAW:-https://raw.githubusercontent.com/samiljimenezy/Poly/main/releases}"
USUARIO="poly"
CASA="/home/$USUARIO"
OPT="/opt/poly"
PANTALLA=":1"
RESOLUCION="${POLY_RESOLUCION:-1600x1000x24}"

di()   { printf '\033[1;36m[POLY]\033[0m %s\n' "$*"; }
falla(){ printf '\033[1;31m[POLY] %s\033[0m\n' "$*" >&2; exit 1; }
SUDO=""; [ "$(id -u)" -eq 0 ] || SUDO="sudo"
como_poly() { if [ -z "$SUDO" ]; then runuser -u "$USUARIO" -- "$@"; else sudo -u "$USUARIO" "$@"; fi; }

arquitectura() {
  case "$(dpkg --print-architecture)" in
    arm64) echo arm64 ;;
    amd64) echo x64 ;;
    *) falla "Arquitectura no soportada: $(dpkg --print-architecture). Usa una máquina arm64 (Ampere A1)." ;;
  esac
}

paquetes() {
  di "Instalando paquetes del sistema (pantalla virtual, visor y bibliotecas de Electron)…"
  $SUDO apt-get update -y
  $SUDO DEBIAN_FRONTEND=noninteractive apt-get install -y \
    curl ca-certificates xvfb x11vnc novnc python3-websockify \
    fonts-dejavu-core fonts-noto-color-emoji \
    libgtk-3-0 libnss3 libgbm1 libxss1 libatk-bridge2.0-0 libdrm2 libxkbcommon0 libsecret-1-0 libxshmfence1 libnotify4
  # El nombre de la biblioteca de sonido cambió en Ubuntu 24.04.
  $SUDO DEBIAN_FRONTEND=noninteractive apt-get install -y libasound2t64 2>/dev/null \
    || $SUDO DEBIAN_FRONTEND=noninteractive apt-get install -y libasound2
}

usuario() {
  if ! id "$USUARIO" >/dev/null 2>&1; then
    di "Creando el usuario de sistema «$USUARIO» (POLY no corre como root)…"
    $SUDO useradd --create-home --shell /usr/sbin/nologin "$USUARIO"
  fi
  $SUDO install -d -o "$USUARIO" -g "$USUARIO" -m 700 "$CASA/.vnc"
}

# Baja releases/<versión>/POLY-<versión>-linux-<arq>.tar.gz (partido en partes), comprueba huellas e instala.
bajar_poly() {
  local v="$1" arq pkg tmp
  arq="$(arquitectura)"
  pkg="POLY-$v-linux-$arq.tar.gz"
  tmp="$(mktemp -d)"
  trap 'rm -rf "$tmp"' RETURN
  di "Bajando POLY $v ($arq) desde el repositorio…"
  curl -fsSL "$REPO_RAW/$v/SHA256SUMS" -o "$tmp/SHA256SUMS" || falla "No encuentro releases/$v/SHA256SUMS en el repositorio."
  grep -q " $pkg\$" "$tmp/SHA256SUMS" || falla "La versión $v no tiene paquete para servidores $arq."
  local partes
  partes="$(awk '{print $2}' "$tmp/SHA256SUMS" | grep -F "$pkg.part" | sort || true)"
  [ -n "$partes" ] || falla "No hay partes de $pkg en SHA256SUMS."
  for p in $partes; do
    curl -fsSL --retry 3 "$REPO_RAW/$v/$p" -o "$tmp/$p"
  done
  ( cd "$tmp" && grep -F "$pkg.part" SHA256SUMS | sha256sum -c --quiet ) || falla "Una parte bajada no coincide con su huella."
  # shellcheck disable=SC2086
  ( cd "$tmp" && cat $partes > "$pkg" && grep " $pkg\$" SHA256SUMS | sha256sum -c --quiet ) || falla "El paquete unido no coincide con su huella."
  $SUDO rm -rf "$OPT/$v"
  $SUDO install -d "$OPT/$v"
  $SUDO tar xzf "$tmp/$pkg" -C "$OPT/$v" --strip-components=1
  # Mantiene el sandbox de Chromium (no se usa --no-sandbox): el ayudante debe ser de root con setuid.
  $SUDO chown root:root "$OPT/$v/chrome-sandbox"
  $SUDO chmod 4755 "$OPT/$v/chrome-sandbox"
  $SUDO ln -sfn "$OPT/$v" "$OPT/actual"
  di "POLY $v instalado en $OPT/$v"
}

clave_vnc() {
  local clave
  clave="$(head -c 512 /dev/urandom | LC_ALL=C tr -dc 'A-Za-z0-9')"
  clave="${clave:0:8}"   # VNC sólo usa 8 caracteres
  como_poly x11vnc -storepasswd "$clave" "$CASA/.vnc/passwd" >/dev/null 2>&1
  $SUDO chmod 600 "$CASA/.vnc/passwd"
  echo
  di "Clave del visor (anótala; no se vuelve a mostrar): $clave"
  echo
}

servicio() { # nombre, contenido
  echo "$2" | $SUDO tee "/etc/systemd/system/$1.service" >/dev/null
}

servicios() {
  di "Creando los servicios (arrancan solos y se reinician si algo falla)…"
  servicio poly-pantalla "[Unit]
Description=POLY · pantalla virtual
After=network-online.target
[Service]
User=$USUARIO
ExecStart=/usr/bin/Xvfb $PANTALLA -screen 0 $RESOLUCION -nolisten tcp
Restart=always
RestartSec=5
[Install]
WantedBy=multi-user.target"

  servicio poly "[Unit]
Description=POLY (dinero ficticio)
Wants=network-online.target
After=poly-pantalla.service network-online.target
Requires=poly-pantalla.service
[Service]
User=$USUARIO
Environment=DISPLAY=$PANTALLA
Environment=POLY_SERVIDOR=1
WorkingDirectory=$CASA
ExecStart=$OPT/actual/poly --servidor
KillSignal=SIGTERM
TimeoutStopSec=30
Restart=always
RestartSec=10
[Install]
WantedBy=multi-user.target"

  servicio poly-vnc "[Unit]
Description=POLY · visor VNC (sólo 127.0.0.1)
After=poly-pantalla.service
Requires=poly-pantalla.service
[Service]
User=$USUARIO
ExecStart=/usr/bin/x11vnc -display $PANTALLA -localhost -rfbport 5901 -rfbauth $CASA/.vnc/passwd -forever -shared -noxdamage -quiet
Restart=always
RestartSec=5
[Install]
WantedBy=multi-user.target"

  servicio poly-web "[Unit]
Description=POLY · visor web noVNC (sólo 127.0.0.1:6080)
After=poly-vnc.service
[Service]
User=$USUARIO
ExecStart=/usr/bin/websockify --web /usr/share/novnc 127.0.0.1:6080 127.0.0.1:5901
Restart=always
RestartSec=5
[Install]
WantedBy=multi-user.target"

  $SUDO systemctl daemon-reload
  $SUDO systemctl enable --now poly-pantalla poly poly-vnc poly-web >/dev/null
}

tunel() {
  local token="${POLY_TUNEL_TOKEN:-}"
  if [ -z "$token" ]; then
    echo
    di "Token del túnel de Cloudflare (Zero Trust → Networks → Tunnels → tu túnel → «Install connector»)."
    di "Pega sólo el token largo (no se mostrará). Enter para omitir:"
    read -rs token || true
    echo
  fi
  [ -n "$token" ] || { di "Sin túnel: podrás entrar sólo con un túnel SSH (ver la guía)."; return 0; }
  if ! command -v cloudflared >/dev/null 2>&1; then
    local deb arq
    arq="$(dpkg --print-architecture)"
    deb="$(mktemp --suffix=.deb)"
    di "Instalando cloudflared ($arq)…"
    curl -fsSL "https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-linux-$arq.deb" -o "$deb"
    $SUDO dpkg -i "$deb" >/dev/null
    rm -f "$deb"
  fi
  $SUDO cloudflared service uninstall >/dev/null 2>&1 || true
  $SUDO cloudflared service install "$token" >/dev/null
  di "Túnel de Cloudflare activo. En Cloudflare, el «Public hostname» debe apuntar a http://localhost:6080"
}

estado() {
  for s in poly-pantalla poly poly-vnc poly-web cloudflared; do
    printf '  %-14s %s\n' "$s" "$(systemctl is-active "$s" 2>/dev/null || true)"
  done
  echo "  versión        $(readlink -f "$OPT/actual" 2>/dev/null | xargs -r basename)"
  local logdir="$CASA/.config/POLY/logs"
  if $SUDO test -d "$logdir"; then
    echo "  registro (últimas líneas):"
    $SUDO sh -c "ls -1t '$logdir'/* 2>/dev/null | head -1 | xargs -r tail -n 8" | sed 's/^/    /'
  fi
}

case "${1:-}" in
  instalar)
    v="${2:-$VERSION_POR_DEFECTO}"
    paquetes; usuario; bajar_poly "$v"
    $SUDO test -s "$CASA/.vnc/passwd" || clave_vnc
    servicios; tunel
    sleep 8; estado
    echo
    di "Listo. Entra a https://<tu-subdominio>/vnc.html?autoconnect=1&resize=scale con la clave del visor."
    ;;
  actualizar)
    [ -n "${2:-}" ] || falla "Uso: bash poly-servidor.sh actualizar <versión>"
    bajar_poly "$2"; $SUDO systemctl restart poly; sleep 8; estado ;;
  estado)     estado ;;
  clave-vnc)  clave_vnc; $SUDO systemctl restart poly-vnc ;;
  tunel)      tunel ;;
  reiniciar)  $SUDO systemctl restart poly; sleep 5; estado ;;
  *) sed -n '2,16p' "$0"; exit 1 ;;
esac
