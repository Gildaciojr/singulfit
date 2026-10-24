param([ValidateSet('Ordering', 'Workout', 'Conversation')][string]$Suite = 'Ordering')

$ErrorActionPreference = 'Stop'
$containerName = 'singulfit-a2-certification-20261022'
$inspectionText = & docker inspect $containerName
if ($LASTEXITCODE -ne 0) { throw 'Exclusive test container unavailable.' }
$inspection = @($inspectionText | ConvertFrom-Json)[0]
if (
  $inspection.Name -ne "/$containerName" -or
  $inspection.Config.Labels.'codex.scope' -ne 'singulfit-a2-tests' -or
  -not $inspection.State.Running
) { throw 'Exclusive disposable test container identity mismatch.' }
$bindings = @($inspection.NetworkSettings.Ports.'5432/tcp')
if ($bindings.Count -ne 1 -or $bindings[0].HostIp -ne '127.0.0.1' -or $bindings[0].HostPort -ne '55473') {
  throw 'Exclusive loopback test port mismatch.'
}
$addresses = @($inspection.NetworkSettings.Networks.PSObject.Properties.Value |
  ForEach-Object { if ($_.IPAddress) { "$($_.IPAddress)/32" } })
if ($addresses.Count -eq 0) { throw 'Test container has no attested server address.' }
$backendRoot = (Resolve-Path (Join-Path $PSScriptRoot '../..')).Path
$settings = @{
  SINGULFIT_P0_INTEGRATION_DATABASE_URL = 'postgresql://codex_a2:codex_a2_test_only@127.0.0.1:55473/singulfit_ordering_a2?schema=public'
  SINGULFIT_P0_ISOLATION = 'A2_EXCLUSIVE_DISPOSABLE'
  SINGULFIT_P0_A2_SERVER_ADDRESSES = ($addresses -join ',')
  OPENAI_API_KEY = $null
}
if ($Suite -eq 'Workout') {
  $settings = @{
    SINGULFIT_WORKOUT_WEEKLY_DATABASE_URL = 'postgresql://codex_a2:codex_a2_test_only@127.0.0.1:55473/singulfit_workout_weekly_a1?schema=public'
    SINGULFIT_WORKOUT_WEEKLY_ISOLATION = 'A2_EXCLUSIVE_DISPOSABLE'
    OPENAI_API_KEY = $null
  }
}
if ($Suite -eq 'Conversation') {
  $settings = @{
    CONVERSATION_CONTINUATION_INTEGRATION_DATABASE_URL = 'postgresql://codex_a2:codex_a2_test_only@127.0.0.1:55473/singulfit_macro_consolidated_a2?schema=public'
    OPENAI_API_KEY = $null
  }
}
$testPath = if ($Suite -eq 'Workout') {
  'src/workout/v2/workout-weekly-program.postgres.integration.spec.ts'
} elseif ($Suite -eq 'Conversation') {
  'src/conversation/tests/conversation-production-incidents.integration.spec.ts'
} else {
  'src/activation/onboarding-ingress-order.postgres.integration.spec.ts'
}
$previous = @{}
foreach ($name in $settings.Keys) { $previous[$name] = [Environment]::GetEnvironmentVariable($name, 'Process') }
$testExit = 1
Push-Location $backendRoot
try {
  foreach ($name in $settings.Keys) { [Environment]::SetEnvironmentVariable($name, $settings[$name], 'Process') }
  # Conversation fixtures replay seven days or twelve turns in one scenario;
  # ordering scenarios also replay a complete multi-turn onboarding.
  # This is a bound for that entire DB scenario, not a per-turn latency SLA;
  # assertions, provider isolation and the other suites' budgets stay intact.
  $scenarioOptions = if ($Suite -in @('Conversation', 'Ordering')) { @('--testTimeout', '30000') } else { @() }
  & node node_modules/jest/bin/jest.js --runInBand --runTestsByPath $testPath @scenarioOptions
  $testExit = $LASTEXITCODE
}
finally {
  foreach ($name in $previous.Keys) { [Environment]::SetEnvironmentVariable($name, $previous[$name], 'Process') }
  Pop-Location
}
exit $testExit

