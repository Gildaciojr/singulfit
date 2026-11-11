#!/usr/bin/env bash
# Writes a separate, inactive configuration file; never restarts anything.
set -euo pipefail
umask 077
[ "$(id -u)" = 0 ] || { echo "Execute como root na VPS."; exit 1; }
[ -d /opt/singulfit/backend ] || exit 1
[ "$(docker inspect -f '{{index .Config.Labels "com.docker.compose.project"}}/{{index .Config.Labels "com.docker.compose.service"}}' singulfit-production-backend-api-1)" = "singulfit-production/backend-api" ] || exit 1
[ ! -e /opt/singulfit/backend/.env.asaas ] && [ ! -L /opt/singulfit/backend/.env.asaas ] || {
  echo "Configuração Asaas já existe. Não será sobrescrita."; exit 1;
}
trap 'unset SINGULFIT_ASAAS_KEY_INPUT SINGULFIT_ASAAS_PILOT_INPUT SINGULFIT_ASAAS_EMAIL_INPUT' EXIT
IFS= read -r -s -p "Cole a chave API de PRODUÇÃO do Asaas (entrada oculta): " SINGULFIT_ASAAS_KEY_INPUT
printf '\n'
IFS= read -r -p "WhatsApp do comprador piloto, com 55 e DDD, apenas números: " SINGULFIT_ASAAS_PILOT_INPUT
IFS= read -r -p "Email para avisos técnicos do webhook: " SINGULFIT_ASAAS_EMAIL_INPUT
export SINGULFIT_ASAAS_KEY_INPUT SINGULFIT_ASAAS_PILOT_INPUT SINGULFIT_ASAAS_EMAIL_INPUT
python3 - <<'PY'
import os, re, secrets
key = os.environ["SINGULFIT_ASAAS_KEY_INPUT"].strip()
phone = os.environ["SINGULFIT_ASAAS_PILOT_INPUT"].strip()
email = os.environ["SINGULFIT_ASAAS_EMAIL_INPUT"].strip()
if not key.startswith("$aact_prod_") or any(ord(c) < 33 or ord(c) > 126 or c in "'\\" for c in key):
    raise SystemExit("Formato de chave de produção inválido; nada foi gravado.")
if not re.fullmatch(r"55\d{10,11}", phone):
    raise SystemExit("WhatsApp inválido; nada foi gravado.")
if not re.fullmatch(r"[A-Za-z0-9.!#$%&*+/=?^_`{|}~-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}", email):
    raise SystemExit("Email inválido; nada foi gravado.")
values = {
    "PAYMENTS_PIX_PROVIDER": "ASAAS",
    "CREDIT_CARD_PAYMENTS_ENABLED": "false",
    "ASAAS_ENVIRONMENT": "PRODUCTION",
    "ASAAS_PRODUCTION_ENABLED": "true",
    "ASAAS_ROLLOUT_MODE": "ALLOWLIST",
    "ASAAS_GLOBAL_AUTHORIZED": "false",
    "ASAAS_ALLOWED_PHONES": phone,
    "ASAAS_API_KEY": key,
    "ASAAS_WEBHOOK_TOKEN": secrets.token_hex(32),
    "ASAAS_WEBHOOK_NOTIFICATION_EMAIL": email,
    "ASAAS_SANDBOX_ENABLED": "false",
}
fd = os.open("/opt/singulfit/backend/.env.asaas", os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600)
with os.fdopen(fd, "w", encoding="utf-8") as f:
    for name, value in values.items():
        f.write(name + "='" + value + "'\n")
print("ASAAS_PRIVATE_CONFIG_SAVED")
print("Arquivo privado criado. Nenhum serviço foi alterado e nenhuma cobrança foi criada.")
PY
