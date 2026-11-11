$ErrorActionPreference = 'Stop'
$testContainer = 'singulfit-a2-certification-20261022'
$inspection = @((& docker inspect $testContainer | ConvertFrom-Json))[0]
if ($LASTEXITCODE -ne 0 -or $inspection.Config.Labels.'codex.scope' -ne 'singulfit-a2-tests' -or -not $inspection.State.Running) {
  throw 'Exclusive test container identity/state mismatch.'
}
$bindings = @($inspection.NetworkSettings.Ports.'5432/tcp')
if ($bindings.Count -ne 1 -or $bindings[0].HostIp -ne '127.0.0.1' -or $bindings[0].HostPort -ne '55473') {
  throw 'Exclusive loopback port mismatch.'
}
$backendRoot = (Resolve-Path (Join-Path $PSScriptRoot '../..')).Path
$previousDb = $env:SINGULFIT_ASAAS_DATABASE_URL
$previousKey = $env:OPENAI_API_KEY
Push-Location $backendRoot
$result = 1
try {
  $env:SINGULFIT_ASAAS_DATABASE_URL = 'postgresql://codex_a2:codex_a2_test_only@127.0.0.1:55473/singulfit_asaas_sandbox?schema=public'
  Remove-Item Env:OPENAI_API_KEY -ErrorAction SilentlyContinue
  & node node_modules/jest/bin/jest.js --runInBand --runTestsByPath src/payments/a4-commercial-recovery.postgres.integration.spec.ts
  $result = $LASTEXITCODE
} finally {
  $env:SINGULFIT_ASAAS_DATABASE_URL = $previousDb
  $env:OPENAI_API_KEY = $previousKey
  Pop-Location
}
exit $result
