#!/usr/bin/env bash
# One controlled cutover for the verified 8f23a17 candidate; no other project.
set -Eeuo pipefail
umask 077
DIR=/opt/singulfit/release-builds/asaas-pilot-20261111
IMAGE=singulfit-backend:asaas-8f23a17
REV=8f23a17e679833202014cc2a938ad8bb8af44bc0
PG=singulfit-production-postgres-1
SERVICES=(backend-api worker-outbox worker-ai worker-automation)
CONTAINERS=()
for service in "${SERVICES[@]}"; do CONTAINERS+=("singulfit-production-$service-1"); done
BASE=(
  /opt/singulfit/backend/docker-compose.prod.yml
  /opt/singulfit/release-builds/cutover-5a967131/required.override.yml
  /opt/singulfit/release-builds/rc-70fc5ac/rc-70fc5ac.override.yml
  /opt/singulfit/release-builds/rc-54909e9/saray-only-workout-v15.override.yml
  /opt/singulfit/release-builds/rc-4160f20/v15-allowlist.override.yml
  /opt/singulfit/release-builds/rc-70fc5ac/canary-weekly-report.override.yml
)
COMPOSE=(docker compose --env-file /opt/singulfit/backend/.env.production -p singulfit-production)
for path in "${BASE[@]}" "$DIR/asaas-pilot.override.yml"; do COMPOSE+=(-f "$path"); done
export SINGULFIT_CANDIDATE_IMAGE="$IMAGE"
old_stopped=0
new_started=0
on_error() {
  code=$?
  trap - ERR
  if [ "$old_stopped" = 1 ] && [ "$new_started" = 0 ]; then
    docker start "${CONTAINERS[@]}" >/dev/null || true
    echo OLD_SERVICES_RESTARTED_AFTER_BLOCKED_CUTOVER
  fi
  echo "ASAAS_CUTOVER_FAILED stage_new_started=$new_started; review required; no blind rollback"
  exit "$code"
}
trap on_error ERR
[ "$(id -u)" = 0 ]
case "${1:-}" in preflight|deploy|webhook) ;; *) echo 'Use preflight, deploy ou webhook'; exit 1 ;; esac
[ "$(docker image inspect -f '{{index .Config.Labels "org.opencontainers.image.revision"}}' "$IMAGE")" = "$REV" ]
if [ "$1" = webhook ]; then
  for container in "${CONTAINERS[@]}"; do
    [ "$(docker inspect -f '{{index .Config.Labels "com.docker.compose.project"}}' "$container")" = singulfit-production ]
    [ "$(docker inspect -f '{{index .Config.Labels "org.opencontainers.image.revision"}}' "$container")" = "$REV" ]
  done
  "${COMPOSE[@]}" run --rm --no-deps -T backend-api node dist/cli/asaas-configure-webhook.js --apply
  exit 0
fi
[ "$(docker inspect -f '{{index .Config.Labels "com.docker.compose.project"}}/{{index .Config.Labels "com.docker.compose.service"}}' "$PG")" = singulfit-production/postgres ]
for index in "${!CONTAINERS[@]}"; do
  container="${CONTAINERS[$index]}"
  [ "$(docker inspect -f '{{index .Config.Labels "com.docker.compose.project"}}' "$container")" = singulfit-production ]
  [ "$(docker inspect -f '{{index .Config.Labels "com.docker.compose.service"}}' "$container")" = "${SERVICES[$index]}" ]
  [ "$(docker inspect -f '{{.Config.Image}}' "$container")" = singulfit-backend:rc-70fc5ac ]
done
python3 "$DIR/asaas-compose-preflight.py" "$IMAGE"
"${COMPOSE[@]}" run --rm --no-deps -T backend-api node dist/cli/asaas-configure-webhook.js --credentials-only
[ "$(readlink -f /opt/singulfit/frontend/dist)" = /opt/singulfit/frontend/dist ]
echo '4de84adfb34f0d01bfe43fe726047110a37536b806003ddb5af4a1e2d52d6f81  frontend-dist-8f23a17.tgz' | (cd "$DIR" && sha256sum -c -)
if [ "$1" = preflight ]; then echo ASAAS_PILOT_PREFLIGHT_PASS; exit 0; fi

install -d -m 700 /opt/singulfit/backups
DB_BACKUP=/opt/singulfit/backups/pre-asaas-8f23a17-20261111.dump
FRONT_BACKUP="$DIR/frontend-before-8f23a17.tgz"
if [ -e "$DB_BACKUP" ] || [ -e "$FRONT_BACKUP" ]; then echo EXISTING_BACKUP_REQUIRES_REVIEW; false; fi
docker exec "$PG" sh -ec 'test "$POSTGRES_DB" = singulfit; exec pg_dump -Fc -U "$POSTGRES_USER" -d "$POSTGRES_DB"' > "$DB_BACKUP"
[ -s "$DB_BACKUP" ]
tar -czf "$FRONT_BACKUP" -C /opt/singulfit/frontend dist
echo BACKUPS_CREATED

old_stopped=1
echo STOPPING_OLD_SINGULFIT_SERVICES_FOR_LEGACY_GATE
docker stop --time 60 "${CONTAINERS[@]}" >/dev/null
legacy=$(docker exec -i "$PG" sh -ec '
  test "$POSTGRES_DB" = singulfit
  PGOPTIONS="-c default_transaction_read_only=on -c statement_timeout=8000 -c lock_timeout=1000" \
  psql -X -At -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$POSTGRES_DB"
' 2>"$DIR/legacy-gate-error.private.log" <<'SQL'
WITH inflight AS (
  SELECT id, (result->'durableTextOperation'->>'executionContext')::jsonb AS context
  FROM ai_jobs WHERE type='WORKOUT' AND status IN ('PENDING','PROCESSING')
    AND result ? 'durableTextOperation'
)
SELECT count(*) FROM inflight
WHERE context->'applicationInput' IS NULL
   OR jsonb_typeof(context->'applicationInput') IS DISTINCT FROM 'object';
SQL
)
if [ "$legacy" != 0 ]; then echo LEGACY_GATE_BLOCKED; false; fi
echo LEGACY_INFLIGHT_ZERO
"${COMPOSE[@]}" run --rm --no-deps -T migrate
echo MIGRATIONS_APPLIED
new_started=1
"${COMPOSE[@]}" up -d --no-build --no-deps "${SERVICES[@]}"
healthy=0
for attempt in $(seq 1 24); do
  if curl --fail --silent --output /dev/null http://127.0.0.1:3100/api/v1/health/live; then healthy=1; break; fi
  sleep 2
done
[ "$healthy" = 1 ]
for container in "${CONTAINERS[@]}"; do
  [ "$(docker inspect -f '{{.State.Running}}' "$container")" = true ]
  [ "$(docker inspect -f '{{index .Config.Labels "org.opencontainers.image.revision"}}' "$container")" = "$REV" ]
done
echo BACKEND_FOUR_SERVICES_RUNNING

FRONT_STAGE="$DIR/frontend-candidate-8f23a17"
[ ! -e "$FRONT_STAGE" ]
install -d -m 700 "$FRONT_STAGE"
python3 - "$DIR/frontend-dist-8f23a17.tgz" <<'PY'
import pathlib, sys, tarfile
with tarfile.open(sys.argv[1]) as source:
    for member in source.getmembers():
        path = pathlib.PurePosixPath(member.name)
        if path.is_absolute() or '..' in path.parts or not path.parts or path.parts[0] != 'dist' or not (member.isfile() or member.isdir()):
            raise SystemExit('Frontend archive validation failed')
PY
tar -xzf "$DIR/frontend-dist-8f23a17.tgz" -C "$FRONT_STAGE"
find "$FRONT_STAGE/dist" -type f -exec chmod 644 {} +
find "$FRONT_STAGE/dist" -type d -exec chmod 755 {} +
cp -a "$FRONT_STAGE/dist/assets/." /opt/singulfit/frontend/dist/assets/
for file in "$FRONT_STAGE/dist/"*; do
  [ -f "$file" ] || continue
  name=$(basename "$file")
  [ "$name" != index.html ] || continue
  [ -e "/opt/singulfit/frontend/dist/$name" ] || install -m 644 "$file" "/opt/singulfit/frontend/dist/$name"
done
install -m 644 "$FRONT_STAGE/dist/index.html" /opt/singulfit/frontend/dist/.index-asaas-8f23a17.tmp
mv -T /opt/singulfit/frontend/dist/.index-asaas-8f23a17.tmp /opt/singulfit/frontend/dist/index.html
echo FRONTEND_CHECKOUT_PIX_PUBLISHED_OLD_ASSETS_RETAINED
"${COMPOSE[@]}" run --rm --no-deps -T backend-api node dist/cli/asaas-configure-webhook.js
echo ASAAS_PILOT_CODE_PUBLISHED_WEBHOOK_CREATION_IS_NEXT_STEP
