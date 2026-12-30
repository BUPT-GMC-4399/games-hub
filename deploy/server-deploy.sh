#!/usr/bin/env bash
set -euo pipefail

VERSION_TAG="${1:?Usage: server-deploy.sh <version_tag> <payload_tar_gz> [app_domain]}"
PAYLOAD_FILE="${2:?Usage: server-deploy.sh <version_tag> <payload_tar_gz> [app_domain]}"
APP_DOMAIN_ARG="${3:-games.luty.tech}"

APP_DIR="$(cd "$(dirname "$0")" && pwd)"
ENV_FILE="${APP_DIR}/.env"
BUILD_CTX="${APP_DIR}/.build-ctx"
IMAGE_TAG="games-hub:${VERSION_TAG}"

mkdir -p "${APP_DIR}/data/games" "${APP_DIR}/data/covers"

rm -rf "${BUILD_CTX}"
mkdir -p "${BUILD_CTX}"
trap 'rm -rf "${BUILD_CTX}"' EXIT

tar -xzf "${PAYLOAD_FILE}" -C "${BUILD_CTX}"
cp "${APP_DIR}/Dockerfile.release" "${BUILD_CTX}/Dockerfile.release"
chmod 0755 "${BUILD_CTX}/games-hub"
test -s "${BUILD_CTX}/dist/index.html"
test -s "${BUILD_CTX}/dist/docs/index.html"

# Initialize .env once; never overwrite existing database password.
if [ ! -f "${ENV_FILE}" ]; then
  PG_PASS="$(openssl rand -hex 24)"
  cat > "${ENV_FILE}" <<EOF
APP_DOMAIN=${APP_DOMAIN_ARG}
POSTGRES_PASSWORD=${PG_PASS}
GAMES_HUB_IMAGE=${IMAGE_TAG}
COOKIE_SECURE=true
GITHUB_GAMES_ORG=BUPT-GMC-4399
GITHUB_GAMES_TOKEN=
RUST_LOG=info
EOF
  chmod 600 "${ENV_FILE}"
else
  if grep -q '^GAMES_HUB_IMAGE=' "${ENV_FILE}"; then
    sed -i "s|^GAMES_HUB_IMAGE=.*|GAMES_HUB_IMAGE=${IMAGE_TAG}|" "${ENV_FILE}"
  else
    echo "GAMES_HUB_IMAGE=${IMAGE_TAG}" >> "${ENV_FILE}"
  fi
  if ! grep -q '^APP_DOMAIN=' "${ENV_FILE}"; then
    echo "APP_DOMAIN=${APP_DOMAIN_ARG}" >> "${ENV_FILE}"
  fi
fi

docker build -f "${BUILD_CTX}/Dockerfile.release" -t "${IMAGE_TAG}" -t "games-hub:latest" "${BUILD_CTX}"
rm -f "${PAYLOAD_FILE}"

cd "${APP_DIR}"
docker compose -f compose.server.yaml --env-file "${ENV_FILE}" up -d --remove-orphans

# Wait for local health endpoint
for i in $(seq 1 30); do
  if body="$(curl -fsS --max-time 3 http://127.0.0.1:48300/api/health 2>/dev/null)"; then
    if echo "${body}" | grep -q '"status":"ok"'; then
      echo "Games Hub ${VERSION_TAG} is healthy: ${body}"
      break
    fi
  fi
  if [ "$i" -eq 30 ]; then
    echo "Games Hub failed health check; recent logs:"
    docker compose -f compose.server.yaml logs --tail=60 app
    exit 1
  fi
  sleep 2
done

# Keep only the 3 most recent versioned images
OLD_IMAGES="$(docker images --format '{{.Repository}}:{{.Tag}}' games-hub \
  | grep -v '^games-hub:latest$' \
  | grep -v "^${IMAGE_TAG}$" \
  | tail -n +3 || true)"
if [ -n "${OLD_IMAGES}" ]; then
  echo "${OLD_IMAGES}" | xargs -r docker rmi >/dev/null 2>&1 || true
fi
