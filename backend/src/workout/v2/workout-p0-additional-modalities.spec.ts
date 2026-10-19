import { WorkoutPlanV2Parser } from './workout-plan-v2.parser';
import { WorkoutPlanV2Validator } from './workout-plan-v2.validator';
import { WorkoutPlanningStrategyService } from './workout-planning-strategy.service';
import {
  homeIncidentCandidate,
  homeIncidentContext,
} from './workout-home-incident.fixtures';
import type { GeneratedWorkoutPlanV2Candidate } from './workout-plan-v2.contract';
import type { WorkoutModality } from './workout-planning-artifact.contract';

describe('P0 additional supported modalities — authored offline candidates', () => {
  const parser = new WorkoutPlanV2Parser();
  const validator = new WorkoutPlanV2Validator();
  it.each(['OUTDOOR_WORKOUT', 'CALISTHENICS', 'GENERAL_FITNESS'] as const)(
    '%s preserves bodyweight constraints and rejects an unconfirmed machine',
    (modality) => {
      const base = homeIncidentContext();
      const context = {
        ...base,
        modality: { status: 'CONFIRMED' as const, value: modality },
      };
      const strategy = new WorkoutPlanningStrategyService().build(context);
      const candidate: GeneratedWorkoutPlanV2Candidate = {
        ...homeIncidentCandidate(),
        modality,
        title: 'Plano corporal de condicionamento',
        sessions: homeIncidentCandidate().sessions.map((session) => ({
          ...session,
          label: 'Corpo inteiro',
          blocks: session.blocks.map((block) => ({
            ...block,
            activities: block.activities.map((activity) =>
              activity.movementPattern === 'PUSH'
                ? {
                    ...activity,
                    name: 'Flexão com joelhos apoiados',
                    publicIdentity: {
                      plane: 'HORIZONTAL',
                      targetRegion: 'CHEST',
                      bodyPosition: 'KNEELING',
                      jointAction: null,
                    },
                    instruction:
                      'Mantenha os joelhos apoiados e a amplitude confortável.',
                  }
                : activity,
            ),
          })),
        })),
      };
      expect(
        validator.validate(
          parser.parse(JSON.stringify(candidate)),
          context,
          strategy,
          true,
          true,
          true,
        ).status,
      ).not.toBe('INVALID');
      const unauthorized = {
        ...candidate,
        sessions: candidate.sessions.map((session) => ({
          ...session,
          blocks: session.blocks.map((block) => ({
            ...block,
            activities: block.activities.map((activity) => ({
              ...activity,
              equipment: ['MACHINE' as const],
            })),
          })),
        })),
      };
      expect(
        validator.validate(unauthorized, context, strategy, true, true, true)
          .issues,
      ).toContainEqual(
        expect.objectContaining({
          code: 'EQUIPMENT_UNAVAILABLE',
          severity: 'ERROR',
        }),
      );
    },
  );
  it.each(['MOBILITY', 'ACTIVE_RECOVERY'] as const)(
    '%s has executable mobility and does not authorize intense recovery',
    (modality: WorkoutModality) => {
      const base = homeIncidentContext();
      const context = {
        ...base,
        modality: { status: 'CONFIRMED' as const, value: modality },
      };
      const strategy = new WorkoutPlanningStrategyService().build(context);
      const candidate: GeneratedWorkoutPlanV2Candidate = {
        ...homeIncidentCandidate(),
        modality,
        title: 'Mobilidade confortável e recuperação',
        sessions: homeIncidentCandidate().sessions.map((session) => ({
          ...session,
          label: 'Mobilidade e caminhada leve',
          blocks: session.blocks.map((block) =>
            block.type !== 'STRENGTH'
              ? block
              : {
                  ...block,
                  type: 'MOBILITY',
                  title: 'Mobilidade de quadril',
                  activities: [
                    {
                      activityKey: `${session.sessionKey}-mobility`,
                      kind: 'MOBILITY',
                      name: 'Mobilidade controlada de quadril',
                      source: 'MODEL_GENERATED',
                      movementPattern: 'MOBILITY',
                      publicIdentity: {
                        plane: 'SAGITTAL',
                        targetRegion: 'HIPS',
                        bodyPosition: 'STANDING',
                        jointAction: 'FLEXION',
                      },
                      equipment: ['BODYWEIGHT'],
                      instruction:
                        'Faça movimentos lentos, com pausas, sem forçar a amplitude.',
                      alerts: [],
                      appliedConstraintCodes: [],
                      repetitions: null,
                      holdSeconds: null,
                      durationSeconds: 1800,
                    },
                  ],
                },
          ),
        })),
      };
      expect(
        validator.validate(
          parser.parse(JSON.stringify(candidate)),
          context,
          strategy,
          true,
          true,
          true,
        ).status,
      ).not.toBe('INVALID');
      if (modality === 'ACTIVE_RECOVERY') {
        const intense = {
          ...candidate,
          sessions: candidate.sessions.map((session) => ({
            ...session,
            blocks: session.blocks.map((block) => ({
              ...block,
              activities: block.activities.map((activity) =>
                activity.kind === 'ENDURANCE'
                  ? { ...activity, intensity: 'HIGH' as const }
                  : activity,
              ),
            })),
          })),
        };
        expect(
          validator.validate(intense, context, strategy, true, true, true)
            .status,
        ).toBe('INVALID');
      }
    },
  );
});
