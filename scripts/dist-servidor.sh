#!/usr/bin/env bash
# Compila el paquete de POLY para servidores Linux (Oracle Ampere = arm64): dist/POLY-<versión>-linux-<arq>.tar.gz
# Uso: bash scripts/dist-servidor.sh [arm64|x64]   (por defecto arm64)
set -euo pipefail
cd "$(dirname "$0")/.."
ARCH="${1:-arm64}"
npm run typecheck
npm test
npm run build
rm -rf dist
npx electron-builder --linux tar.gz "--$ARCH" --publish never
ls -l dist/*.tar.gz
sha256sum dist/*.tar.gz
