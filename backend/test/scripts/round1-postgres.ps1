param(
  [string]$DatabaseUrl = 'postgresql://codex_a2:codex_a2_test_only@127.0.0.1:55473/singulfit_macro_consolidated_a2?schema=public'
)

$ErrorActionPreference = 'Stop'
$target = [uri]$DatabaseUrl
if (
  $target.Scheme -ne 'postgresql' -or
  $target.Host -notin @('127.0.0.1', 'localhost') -or
  $target.Port -ne 55473 -or
  $target.AbsolutePath -ne '/singulfit_macro_consolidated_a2' -or
  $target.Query -ne '?schema=public' -or
  $target.UserInfo -notlike 'codex_a2:*'
) {
  throw 'Only the dedicated local Round 1 test database on port 55473 is allowed.'
}

# This script runs fixtures only; it does not create databases or apply migrations.
$backendRoot = (Resolve-Path (Join-Path $PSScriptRoot '../..')).Path
$jestPath = Join-Path $backendRoot 'node_modules/jest/bin/jest.js'
$databaseVariables = @(
  'CONVERSATION_CONTINUATION_INTEGRATION_DATABASE_URL',
  'NUTRITION_INTAKE_INTEGRATION_DATABASE_URL',
  'COMMERCIAL_ENTITLEMENTS_INTEGRATION_DATABASE_URL',
  'NUTRITION_SHADOW_ANALYTICS_INTEGRATION_DATABASE_URL',
  'NUTRITION_SHADOW_COMPARISON_INTEGRATION_DATABASE_URL',
  'NUTRITION_SHADOW_RUNTIME_EVIDENCE_INTEGRATION_DATABASE_URL',
  'NUTRITION_SHADOW_RUNTIME_INTEGRATION_DATABASE_URL',
  'NUTRITION_SHADOW_INTEGRATION_DATABASE_URL'
)
$testPaths = @(
  'src/entitlements/commercial-quota.integration.spec.ts',
  'src/nutrition/nutrition-intake-ledger.integration.spec.ts',
  'src/automation/coach-weekly-delivery.integration.spec.ts',
  'src/conversation/tests/conversation-continuation.integration.spec.ts',
  'src/entitlements/commercial-reservation.integration.spec.ts',
  'src/diet/v2/shadow-analytics/nutrition-shadow-analytics.integration.spec.ts',
  'src/diet/v2/shadow-comparison/nutrition-shadow-comparison.persistence.integration.spec.ts',
  'src/diet/v2/shadow-runtime/nutrition-shadow-runtime-decision.persistence.integration.spec.ts',
  'src/diet/v2/shadow-runtime/prisma-nutrition-shadow-runtime-result.reader.integration.spec.ts',
  'src/diet/v2/shadow/nutrition-shadow.persistence.integration.spec.ts'
)

$previousValues = @{}
foreach ($name in @($databaseVariables) + @('OPENAI_API_KEY')) {
  $previousValues[$name] = [Environment]::GetEnvironmentVariable($name, 'Process')
}

$testExit = 1
Push-Location $backendRoot
try {
  foreach ($name in $databaseVariables) {
    [Environment]::SetEnvironmentVariable($name, $DatabaseUrl, 'Process')
  }
  [Environment]::SetEnvironmentVariable('OPENAI_API_KEY', $null, 'Process')
  & node $jestPath --runInBand --runTestsByPath @testPaths
  $testExit = $LASTEXITCODE
}
finally {
  foreach ($name in $previousValues.Keys) {
    [Environment]::SetEnvironmentVariable($name, $previousValues[$name], 'Process')
  }
  Pop-Location
}

exit $testExit
