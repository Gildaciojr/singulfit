import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import {
  compileWorkoutDraftV14,
  parseWorkoutDraftV14,
  WorkoutDraftCompilationError,
} from './workout-v14.compiler';
import { compileWorkoutWeeklyProgram } from './workout-weekly-program.compiler';
import type { WorkoutPlanningContext } from './workout-planning-context.contract';
import type { WorkoutPlanningStrategy } from './workout-planning-strategy.contract';
const evidence = process.env.SINGULFIT_WORKOUT_V14_NEGATIVE_EVIDENCE;
if (
  evidence &&
  resolve(evidence) !== resolve(tmpdir(), 'singulfit-v14-final-canary-20261016')
)
  throw Error('Exclusive synthetic V14 canary evidence required');
(evidence ? describe : describe.skip)(
  'Six immutable real V14 negatives; no provider or job reopening',
  () => {
    it.each([0, 1, 2, 3, 4, 5])(
      'keeps original rejection for scenario %s, never treats it as a V15 approval',
      (index) => {
        const file = join(evidence!, `draft-${index}-0.json`),
          before = readFileSync(file);
        const hash = createHash('sha256').update(before).digest('hex');
        const frozen = JSON.parse(
          readFileSync(join(evidence!, `prepared-${index}.json`), 'utf8'),
        ) as {
          prepared: { context: WorkoutPlanningContext };
          strategy: WorkoutPlanningStrategy;
        };
        const result = JSON.parse(
          readFileSync(join(evidence!, `result-${index}.json`), 'utf8'),
        ) as { issues: readonly unknown[] };
        let failure: unknown;
        try {
          compileWorkoutDraftV14(
            parseWorkoutDraftV14(before.toString('utf8')),
            frozen.prepared.context,
            frozen.strategy,
          );
        } catch (error: unknown) {
          failure = error;
        }
        expect(failure).toBeInstanceOf(WorkoutDraftCompilationError);
        expect(
          (failure as WorkoutDraftCompilationError).validation.issues.length,
        ).toBe(result.issues.length);
        expect(() =>
          compileWorkoutWeeklyProgram(
            before.toString('utf8'),
            frozen.prepared.context,
            frozen.strategy,
          ),
        ).toThrow(WorkoutDraftCompilationError);
        expect(
          createHash('sha256').update(readFileSync(file)).digest('hex'),
        ).toBe(hash);
      },
    );
  },
);
