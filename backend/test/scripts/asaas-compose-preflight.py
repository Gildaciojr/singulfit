"""Read-only effective Compose validation; never emits the resolved environment."""
import json
import os
import re
import subprocess
import sys

BASE_FILES = [
    "/opt/singulfit/backend/docker-compose.prod.yml",
    "/opt/singulfit/release-builds/cutover-5a967131/required.override.yml",
    "/opt/singulfit/release-builds/rc-70fc5ac/rc-70fc5ac.override.yml",
    "/opt/singulfit/release-builds/rc-54909e9/saray-only-workout-v15.override.yml",
    "/opt/singulfit/release-builds/rc-4160f20/v15-allowlist.override.yml",
    "/opt/singulfit/release-builds/rc-70fc5ac/canary-weekly-report.override.yml",
]
SERVICES = ["backend-api", "worker-outbox", "worker-ai", "worker-automation"]
STAGE = "INITIAL"


def run(*args, env=None):
    result = subprocess.run(args, capture_output=True, text=True, check=False, env=env)
    if result.returncode:
        raise ValueError("command failed")
    return result.stdout


def main():
    global STAGE
    image = sys.argv[1]
    if not re.fullmatch(r"singulfit-backend:asaas-[0-9a-f]{7,40}", image):
        raise ValueError("invalid candidate")
    STAGE = "CONTAINER_IDENTITY"
    current = json.loads(run("docker", "inspect", "singulfit-production-backend-api-1"))[0]
    labels = current["Config"]["Labels"]
    if labels.get("com.docker.compose.project") != "singulfit-production" or labels.get("com.docker.compose.service") != "backend-api":
        raise ValueError("wrong project")
    if labels.get("com.docker.compose.project.config_files") != ",".join(BASE_FILES):
        raise ValueError("production compose changed; review required")
    override = os.path.join(os.path.dirname(os.path.abspath(__file__)), "asaas-pilot.override.yml")
    command = ["docker", "compose", "--env-file", "/opt/singulfit/backend/.env.production", "-p", "singulfit-production"]
    for path in BASE_FILES + [override]:
        command += ["-f", path]
    environment = dict(os.environ, SINGULFIT_CANDIDATE_IMAGE=image)
    STAGE = "COMPOSE_RESOLUTION"
    configuration = json.loads(run(*(command + ["config", "--format", "json"]), env=environment))
    seen = []
    for name in SERVICES:
        STAGE = "SERVICE_" + name
        service = configuration["services"][name]
        STAGE = "SERVICE_" + name + "_IMAGE"
        if service["image"] != image:
            raise ValueError("image mismatch")
        values = service["environment"]
        for key, expected in {
            "PAYMENTS_PIX_PROVIDER": "ASAAS", "CREDIT_CARD_PAYMENTS_ENABLED": "false",
            "ASAAS_ENVIRONMENT": "PRODUCTION", "ASAAS_PRODUCTION_ENABLED": "true",
            "ASAAS_ROLLOUT_MODE": "ALLOWLIST", "ASAAS_GLOBAL_AUTHORIZED": "false",
            "ASAAS_SANDBOX_ENABLED": "false",
        }.items():
            STAGE = "SERVICE_" + name + "_" + key
            if values.get(key) != expected:
                raise ValueError("mode mismatch")
        # Compose config escapes literal '$' as '$$' for round-trip rendering.
        # Decode that representation; never change the private source file.
        key = values.get("ASAAS_API_KEY", "").replace("$$", "$")
        token = values.get("ASAAS_WEBHOOK_TOKEN", "")
        phone = values.get("ASAAS_ALLOWED_PHONES", "")
        STAGE = "SERVICE_" + name + "_PRIVATE_VALUES"
        if not key.startswith("$aact_prod_"):
            STAGE += "_API_KEY_PREFIX"
            raise ValueError("invalid private settings")
        if not 32 <= len(token) <= 255 or key == token:
            STAGE += "_WEBHOOK_TOKEN"
            raise ValueError("invalid private settings")
        if not re.fullmatch(r"55\d{10,11}", phone):
            STAGE += "_PILOT_PHONE"
            raise ValueError("invalid private settings")
        seen.append((key, token, phone))
    if len(set(seen)) != 1 or configuration["services"]["migrate"]["image"] != image:
        raise ValueError("inconsistent services")
    print("ASAAS_COMPOSE_PREFLIGHT_PASS image=PASS four_services=PASS pilot=PASS secrets_present=YES")


if __name__ == "__main__":
    try:
        main()
    except Exception:
        print("ASAAS_COMPOSE_PREFLIGHT_FAILED_NO_SECRETS_SHOWN stage=" + STAGE)
        sys.exit(1)
