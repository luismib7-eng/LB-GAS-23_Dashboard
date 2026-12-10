#!/usr/bin/env bash
# Arranca la demostración en GitHub Codespaces (o en cualquier contenedor con
# Node 18+ y Python 3). Supabase y Stripe van SIMULADOS: no hace falta ninguna
# cuenta ni llave, y no hay cobros. Ver docs/SAAS.md, sección 5.7.
set -euo pipefail
cd "$(dirname "$0")/.."
R2=/tmp/lbgas23-r2
python3 scripts/publicar_r2.py --origen . --salida "$R2" --sin-subir
node scripts/construir_web.mjs
pkill -f "tests/e2e/servidor.mjs" 2>/dev/null || true
nohup node tests/e2e/servidor.mjs 8799 "$R2" > /tmp/lbgas23-demo.log 2>&1 &
sleep 2
cat /tmp/lbgas23-demo.log
echo "Abre la pestaña «Puertos» → 8799 → y entra a /demo/"
