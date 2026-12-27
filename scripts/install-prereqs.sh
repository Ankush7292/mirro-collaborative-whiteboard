#!/usr/bin/env bash
# Mirro — One-shot local prerequisite & database setup for Linux Mint 22.x (Ubuntu 24.04 "noble")
# 1. Installs Docker Engine + Docker Compose plugin
# 2. Starts PostgreSQL 16 + Redis 7 via docker-compose.yml
# 3. Waits for healthchecks and runs Drizzle DB migrations (all 13 tables)
#
# Usage: bash ~/Downloads/mirro/scripts/install-prereqs.sh
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PROJECT_DIR="$(cd "${SCRIPT_DIR}/.." && pwd)"

UBUNTU_CODENAME="$(. /etc/os-release && echo "${UBUNTU_CODENAME:-noble}")"
echo ">> Detected OS base codename: ${UBUNTU_CODENAME}"

if ! command -v docker >/dev/null 2>&1; then
  echo ">> Removing any conflicting legacy packages"
  for pkg in docker.io docker-doc docker-compose docker-compose-v2 podman-docker containerd runc; do
    sudo apt-get remove -y "$pkg" >/dev/null 2>&1 || true
  done

  echo ">> Installing apt prerequisites"
  sudo apt-get update --allow-releaseinfo-change
  sudo apt-get install -y ca-certificates curl

  echo ">> Adding Docker official GPG key and apt repository"
  sudo install -m 0755 -d /etc/apt/keyrings
  sudo curl -fsSL https://download.docker.com/linux/ubuntu/gpg -o /etc/apt/keyrings/docker.asc
  sudo chmod a+r /etc/apt/keyrings/docker.asc
  echo "deb [arch=$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/docker.asc] https://download.docker.com/linux/ubuntu ${UBUNTU_CODENAME} stable" \
    | sudo tee /etc/apt/sources.list.d/docker.list >/dev/null

  echo ">> Installing Docker Engine + Docker Compose plugin"
  sudo apt-get update --allow-releaseinfo-change
  sudo apt-get install -y docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin
else
  echo ">> Docker already installed: $(docker --version)"
fi

echo ">> Enabling and starting Docker daemon"
sudo systemctl enable --now docker
sudo usermod -aG docker "${USER}" || true

echo ">> Docker versions:"
sudo docker --version
sudo docker compose version

echo ">> Starting PostgreSQL 16 + Redis 7 containers..."
sudo docker compose -f "${PROJECT_DIR}/docker-compose.yml" up -d

echo ">> Waiting for PostgreSQL to become ready..."
for i in $(seq 1 30); do
  if sudo docker exec mirro-postgres pg_isready -U mirro -d mirro >/dev/null 2>&1; then
    echo "   PostgreSQL is ready!"
    break
  fi
  if [ "$i" -eq 30 ]; then
    echo "ERROR: PostgreSQL did not become ready in time."
    sudo docker compose -f "${PROJECT_DIR}/docker-compose.yml" logs postgres
    exit 1
  fi
  sleep 1
done

echo ">> Waiting for Redis to become ready..."
for i in $(seq 1 15); do
  if [ "$(sudo docker exec mirro-redis redis-cli ping 2>/dev/null || true)" = "PONG" ]; then
    echo "   Redis is ready (PONG)!"
    break
  fi
  sleep 1
done

echo ">> Running Drizzle database migrations..."
if ! command -v pnpm >/dev/null 2>&1; then
  export PATH="${HOME}/.nvm/versions/node/v24.17.0/bin:${PATH}"
fi
cd "${PROJECT_DIR}"
pnpm db:migrate

echo ">> Verifying tables in PostgreSQL:"
sudo docker exec mirro-postgres psql -U mirro -d mirro -c "\dt"

echo
echo "ALL SET! PostgreSQL (localhost:5432) and Redis (localhost:6379) are running and migrated."
echo "(Note: log out & back in later when convenient so you can run 'docker' without 'sudo'.)"
