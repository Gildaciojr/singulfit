import { readFileSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { tmpdir } from 'node:os';
import { WorkoutPlanV2Parser } from './workout-plan-v2.parser';
import { WorkoutPlanV2Validator } from './workout-plan-v2.validator';
import { canonicalizeWorkoutTimedDurations } from './workout-timed-duration.canonicalizer';
import { reconcileWorkoutPrescriptions } from './workout-prescription.policy';
import { WorkoutPlanningStrategyService } from './workout-planning-strategy.service';
import {
  parseWorkoutDraftV14,
  WorkoutDraftCompilationError,
} from './workout-v14.compiler';
import type { PreparedWorkoutPlanningV2 } from './workout-planning-generation.contract';

// Private synthetic provider evidence remains outside Git. No production data.
const evidence = process.env.SINGULFIT_WORKOUT_V13_NEGATIVE_EVIDENCE;
if (
  evidence &&
  resolve(evidence) !== resolve(tmpdir(), 'singulfit-canary-v13-real-20261016')
)
  throw new Error('Unexpected private evidence directory');
(evidence ? describe : describe.skip)(
  'V14 preserves the six real V13 failures as negative evidence, offline',
  () => {
    it.each([0, 1, 2, 3, 4, 5])(
      'does not approve or mutate original real V13 candidate %i',
      (index) => {
        const file = join(evidence!, `candidate-${index}.txt`);
        const text = readFileSync(file, 'utf8');
        const frozen = JSON.parse(
          readFileSync(join(evidence!, `prepared-${index}.json`), 'utf8'),
        ) as { prepared: PreparedWorkoutPlanningV2 };
        const context = frozen.prepared.context;
        if (!context) throw new Error('Missing frozen context');
        let rejected = false;
        try {
          const candidate = reconcileWorkoutPrescriptions(
            canonicalizeWorkoutTimedDurations(
              new WorkoutPlanV2Parser().parse(text),
            ),
          );
          const validation = new WorkoutPlanV2Validator().validate(
            candidate,
            context,
            new WorkoutPlanningStrategyService().build(context, 13),
            true,
            true,
            true,
            true,
            true,
          );
          rejected = validation.status === 'INVALID';
        } catch (error: unknown) {
          // GYM beginner is rejected by the unchanged ASCII-key grammar first.
          expect(index).toBe(2);
          expect(error).toBeInstanceOf(Error);
          rejected = true;
        }
        expect(rejected).toBe(true);
        expect(() => parseWorkoutDraftV14(text)).toThrow(
          WorkoutDraftCompilationError,
        );
        expect(readFileSync(file, 'utf8')).toBe(text);
      },
    );
  },
);
