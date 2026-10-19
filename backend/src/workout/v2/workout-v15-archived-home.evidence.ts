/** Test-only loader: replays a preserved synthetic provider result without API calls. */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { WorkoutPlanningContext } from './workout-planning-context.contract';
import type { WorkoutPlanningStrategy } from './workout-planning-strategy.contract';
import type { WorkoutWeeklyBlueprint } from './workout-weekly-program.contract';
import { compileWorkoutWeeklyProgram } from './workout-weekly-program.compiler';
import { WorkoutPlanV2Validator } from './workout-plan-v2.validator';

function record(value: unknown, label: string): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new Error(`INVALID_ARCHIVED_EVIDENCE:${label}`);
  return value as Record<string, unknown>;
}
function parse(value: string, label: string): Record<string, unknown> {
  return record(JSON.parse(value) as unknown, label);
}
function file(directory: string, name: string): Record<string, unknown> {
  return parse(readFileSync(join(directory, name), 'utf8'), name);
}
export function loadArchivedHomeEvidence(directory: string) {
  const job = file(directory, 'home-terminal-job.json');
  if (job.status !== 'FAILED' || job.type !== 'WORKOUT')
    throw new Error('ARCHIVED_AI_JOB_MUST_REMAIN_FAILED');
  const result = record(job.result, 'job.result');
  const durable = record(result.durableTextOperation, 'durable');
  if (typeof durable.requestInput !== 'string')
    throw new Error('ARCHIVED_REQUEST_NOT_FOUND');
  const input = parse(durable.requestInput, 'requestInput');
  const context = record(input.context, 'context') as unknown as WorkoutPlanningContext;
  const strategy = record(input.strategy, 'strategy') as unknown as WorkoutPlanningStrategy;
  const blueprint = record(input.weeklyBlueprint, 'weeklyBlueprint') as unknown as WorkoutWeeklyBlueprint;
  const attempts = durable.attempts;
  if (!Array.isArray(attempts) || attempts.length !== 1)
    throw new Error('ARCHIVED_PROVIDER_ATTEMPTS_CHANGED');
  const archivedAttempt = record(attempts[0], 'attempt');
  const archivedResponse = record(archivedAttempt.response, 'response');
  const provider = file(directory, 'provider-response-existing.json');
  if (typeof provider.id !== 'string' || provider.id !== archivedResponse.responseId)
    throw new Error('PROVIDER_RESPONSE_ID_MISMATCH');
  if (provider.status !== 'completed' || provider.model !== archivedResponse.model)
    throw new Error('PROVIDER_EVIDENCE_STATUS_MISMATCH');
  const outputs = provider.output;
  if (!Array.isArray(outputs)) throw new Error('PROVIDER_OUTPUT_NOT_FOUND');
  const text = outputs.flatMap((entry: unknown) => {
    const item = record(entry, 'provider.output');
    if (item.type !== 'message' || !Array.isArray(item.content)) return [];
    return item.content.flatMap((c: unknown) => {
      const part = record(c, 'provider.content');
      return part.type === 'output_text' && typeof part.text === 'string'
        ? [part.text]
        : [];
    });
  }).join('');
  if (!text || text !== archivedResponse.outputText)
    throw new Error('ORIGINAL_PROVIDER_OUTPUT_MISMATCH');
  const candidate = compileWorkoutWeeklyProgram(
    text, context, strategy, blueprint, blueprint.requestText,
  );
  const validation = new WorkoutPlanV2Validator().validate(
    candidate, context, strategy, true, true, true, true, true, 15,
  );
  if (validation.status === 'INVALID')
    throw new Error('ARCHIVED_HOME_REPLAY_INVALID:' + JSON.stringify(validation.issues));
  return { candidate, context, strategy, blueprint, validation, text, job };
}
