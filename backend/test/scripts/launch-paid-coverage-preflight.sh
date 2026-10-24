#!/usr/bin/env bash
set -euo pipefail
container=singulfit-production-backend-api-1
identity=$(docker inspect -f '{{index .Config.Labels "com.docker.compose.project"}}/{{index .Config.Labels "com.docker.compose.service"}}' "$container")
test "$identity" = 'singulfit-production/backend-api' || { echo 'Container identity mismatch; audit stopped.' >&2; exit 1; }
script_dir=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
test -f "$script_dir/launch-paid-coverage-preflight.cjs"
docker exec -i -w /app -e SINGULFIT_COVERAGE_AUDIT=READ_ONLY "$container" node < "$script_dir/launch-paid-coverage-preflight.cjs"
