#!/usr/bin/env bash
# Compila POLY-Setup-<versión>.exe desde Linux sin wine (usa scripts/linux-build/wine como shim).
set -euo pipefail
cd "$(dirname "$0")/.."
npm run typecheck
npm test
npm run build
rm -rf dist
PATH="$(pwd)/scripts/linux-build:$PATH" npx electron-builder --win nsis --x64 --publish never
node scripts/hash-dist.mjs
