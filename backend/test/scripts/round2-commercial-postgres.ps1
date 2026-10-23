param(
  [string]$DatabaseUrl = 'postgresql://codex_a2:codex_a2_test_only@127.0.0.1:55473/singulfit_macro_consolidated_a2?schema=public'
)
$ErrorActionPreference = 'Stop'
$target = [uri]$DatabaseUrl
if ($target.Scheme -ne 'postgresql' -or $target.Host -notin @('127.0.0.1', 'localhost') -or $target.Port -ne 55473 -or $target.AbsolutePath -ne '/singulfit_macro_consolidated_a2' -or $target.Query -ne '?schema=public' -or $target.UserInfo -notlike 'codex_a2:*') {
  throw 'Only the dedicated local A4 test database is allowed.'
}
$backendRoot = (Resolve-Path (Join-Path $PSScriptRoot '../..')).Path
$previousUrl = [Environment]::GetEnvironmentVariable('SINGULFIT_A4_DATABASE_URL', 'Process')
$previousKey = [Environment]::GetEnvironmentVariable('OPENAI_API_KEY', 'Process')
Push-Location $backendRoot
$testExit = 1
try {
  [Environment]::SetEnvironmentVariable('SINGULFIT_A4_DATABASE_URL', $DatabaseUrl, 'Process')
  [Environment]::SetEnvironmentVariable('OPENAI_API_KEY', $null, 'Process')
  & node (Join-Path $backendRoot 'node_modules/jest/bin/jest.js') --runInBand --runTestsByPath src/payments/a4-commercial-recovery.postgres.integration.spec.ts
  $testExit = $LASTEXITCODE
}
finally {
  [Environment]::SetEnvironmentVariable('SINGULFIT_A4_DATABASE_URL', $previousUrl, 'Process')
  [Environment]::SetEnvironmentVariable('OPENAI_API_KEY', $previousKey, 'Process')
  Pop-Location
}
exit $testExit
