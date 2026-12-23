#!/usr/bin/env bash
# Levanta el back al abrir el Codespace, para demos con el front de Render.
# Corre en primer plano: Codespaces mata lo que queda en segundo plano cuando
# termina el comando de arranque.
# Sólo arranca si el secreto EXAMLINE_AUTOSTART vale "si": así un Codespace de
# desarrollo no levanta solo un back de producción contra la base.
set -u
LOG=/tmp/examline-back.log
cd "$(dirname "$0")/../examline"

if [ "${EXAMLINE_AUTOSTART:-}" != "si" ]; then
  echo "EXAMLINE_AUTOSTART no está en \"si\": el back no arranca solo."
  exit 0
fi

faltan=""
for v in DATABASE_URL JWT_SECRET SHUFFLE_SECRET CLOUDINARY_URL MOODLE_TOKEN_ENCRYPTION_KEY; do
  [ -n "${!v:-}" ] || faltan="$faltan $v"
done
if [ -n "$faltan" ]; then
  echo "Faltan secretos de Codespaces:$faltan" | tee "$LOG"
  exit 0
fi

if (exec 3<>/dev/tcp/127.0.0.1/4000) 2>/dev/null; then
  echo "El back ya está corriendo."
  exit 0
fi

: >"$LOG"

# Docker tarda unos segundos en estar listo al prender el Codespace
for _ in $(seq 1 60); do
  docker info >/dev/null 2>&1 && break
  sleep 2
done

[ -d node_modules ] || npm ci >>"$LOG" 2>&1
npx prisma generate >>"$LOG" 2>&1

for img in examline-sandbox-python examline-sandbox-node examline-sandbox-c; do
  if [ -z "$(docker images -q "$img")" ]; then
    (cd sandbox && RUNTIME=docker bash ./build.sh) >>"$LOG" 2>&1
    break
  fi
done

export JWT_EXPIRES_IN="${JWT_EXPIRES_IN:-2h}"
export BACKEND_URL="https://${CODESPACE_NAME}-4000.${GITHUB_CODESPACES_PORT_FORWARDING_DOMAIN}"
export FRONTEND_URL="${FRONTEND_URL:-https://examlinetf.onrender.com}"
export EJECUCION_CODIGO=docker TRUST_PROXY=1 NODE_ENV=production

echo "Back arrancando. Dejá esta terminal abierta; el log queda en $LOG"
npm start 2>&1 | tee -a "$LOG"
