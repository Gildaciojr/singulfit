#!/usr/bin/env bash
# Restore only SingulFit payment selection; retain compatible code and webhooks.
set -Eeuo pipefail
umask 077
MODE=${1:-preflight}
[[ "$MODE" = preflight || "$MODE" = deploy ]]
DIR=/opt/singulfit/release-builds/pagbank-restored
SERVICES=(backend-api worker-outbox worker-ai worker-automation)
FILES=$(docker inspect -f '{{index .Config.Labels "com.docker.compose.project.config_files"}}' singulfit-production-backend-api-1)
IFS=, read -ra BASE <<< "$FILES"
COMPOSE=(docker compose --env-file /opt/singulfit/backend/.env.production -p singulfit-production)
for path in "${BASE[@]}"; do
  [[ "$path" = /opt/singulfit/* && -f "$path" ]]
  COMPOSE+=(-f "$path")
done
for service in "${SERVICES[@]}"; do
  container="singulfit-production-$service-1"
  [[ $(docker inspect -f '{{index .Config.Labels "com.docker.compose.project"}}/{{index .Config.Labels "com.docker.compose.service"}}' "$container") = "singulfit-production/$service" ]]
  [[ $(docker inspect -f '{{.Config.Image}}' "$container") = singulfit-backend:asaas-8f23a17 ]]
  [[ $(docker inspect -f '{{index .Config.Labels "com.docker.compose.project.config_files"}}' "$container") = "$FILES" ]]
done
export SINGULFIT_CANDIDATE_IMAGE=singulfit-backend:asaas-8f23a17
OVERRIDE="$DIR/pagbank.override.yml"
[[ -f "$OVERRIDE" ]]
COMPOSE+=(-f "$OVERRIDE")
# No charge is created. The existing order is read only to validate credentials.
"${COMPOSE[@]}" run --rm --no-deps -T backend-api node <<'JS'
const {PrismaClient}=require('@prisma/client');
const db=new PrismaClient();
async function main(){
  if(process.env.PAYMENTS_PIX_PROVIDER!=='PAGBANK'||process.env.CREDIT_CARD_PAYMENTS_ENABLED!=='true'||process.env.ASAAS_ROLLOUT_MODE!=='OFF')throw Error('selection');
  if(process.env.PAGBANK_API_URL?.replace(/\/$/,'')!=='https://api.pagseguro.com'||!process.env.PAGBANK_TOKEN||!process.env.PAGBANK_PUBLIC_KEY)throw Error('credentials');
  const last=await db.payment.findFirst({where:{provider:'PAGBANK',providerOrderId:{not:null}},orderBy:{createdAt:'desc'},select:{providerOrderId:true}});
  if(!last?.providerOrderId?.startsWith('ORDE_'))throw Error('no historical order for verification');
  const r=await fetch('https://api.pagseguro.com/orders/'+encodeURIComponent(last.providerOrderId),{headers:{Authorization:'Bearer '+process.env.PAGBANK_TOKEN},redirect:'error',signal:AbortSignal.timeout(12000)});
  if(!r.ok)throw Error('PagBank read-only validation HTTP '+r.status);
  const order=await r.json();if(order.id!==last.providerOrderId)throw Error('order mismatch');
  console.log(JSON.stringify({state:'PAGBANK_CREDENTIALS_AND_SELECTION_VERIFIED',asaasPayments:await db.payment.count({where:{provider:'ASAAS'}})}));
}
main().catch(e=>{console.error(e.message);process.exitCode=1}).finally(()=>db.$disconnect());
JS
echo 'feaef951d831c22d420c154905e8ed8aeb142bb44899686119f1bbd1df4e7a24  frontend-pagbank.tgz' | (cd "$DIR" && sha256sum -c -)
if [[ "$MODE" = preflight ]]; then echo PAGBANK_RESTORE_PREFLIGHT_PASS; exit 0; fi
STAMP=$(date -u +%Y%m%dT%H%M%SZ)
BACKUP="$DIR/before-$STAMP"
install -d -m 700 "$BACKUP"
cp /opt/singulfit/frontend/dist/index.html "$BACKUP/index.html"
printf '%s\n' "$FILES" > "$BACKUP/compose-files.txt"
[[ $(docker inspect -f '{{index .Config.Labels "com.docker.compose.project"}}/{{index .Config.Labels "com.docker.compose.service"}}' singulfit-production-postgres-1) = singulfit-production/postgres ]]
docker exec singulfit-production-postgres-1 sh -ec 'test "$POSTGRES_DB" = singulfit; exec pg_dump -Fc -U "$POSTGRES_USER" -d "$POSTGRES_DB"' > "$BACKUP/database.dump"
[[ -s "$BACKUP/database.dump" ]]
STAGE="$BACKUP/frontend"
mkdir "$STAGE"
python3 - "$DIR/frontend-pagbank.tgz" "$STAGE" <<'PY'
import pathlib,sys,tarfile
with tarfile.open(sys.argv[1]) as archive:
    for m in archive.getmembers():
        p=pathlib.PurePosixPath(m.name)
        if p.is_absolute() or '..' in p.parts or not p.parts or p.parts[0]!='dist' or not(m.isfile() or m.isdir()):
            raise SystemExit('Unsafe archive')
    archive.extractall(sys.argv[2])
PY
"${COMPOSE[@]}" up -d --no-build --no-deps "${SERVICES[@]}"
ready=0
for attempt in $(seq 1 30); do
  if curl -fsS -o /dev/null http://127.0.0.1:3100/api/v1/health/live; then ready=1; break; fi
  sleep 2
done
[[ "$ready" = 1 ]]
for service in "${SERVICES[@]}"; do
  docker exec "singulfit-production-$service-1" node -e 'if(process.env.PAYMENTS_PIX_PROVIDER!=="PAGBANK"||process.env.CREDIT_CARD_PAYMENTS_ENABLED!=="true"||process.env.ASAAS_ROLLOUT_MODE!=="OFF")process.exit(1)'
done
find "$STAGE/dist" -type f -exec chmod 644 {} +
find "$STAGE/dist" -type d -exec chmod 755 {} +
cp -a "$STAGE/dist/assets/." /opt/singulfit/frontend/dist/assets/
install -m 644 "$STAGE/dist/index.html" /opt/singulfit/frontend/dist/.index-pagbank.tmp
mv -T /opt/singulfit/frontend/dist/.index-pagbank.tmp /opt/singulfit/frontend/dist/index.html
echo PAGBANK_PIX_AND_CARD_RESTORED
