import type {
  GeneratedWorkoutPlanV2Candidate,
  StrengthActivity,
} from './workout-plan-v2.contract';
import {
  qualityContext,
  qualitySession,
  strength,
} from './workout-quality.fixtures';

// Authored synthetic provider output for regression tests only. Never a runtime fallback.
export const HOME_INCIDENT_DAYS = ['MONDAY', 'WEDNESDAY', 'FRIDAY'] as const;

export function homeIncidentContext() {
  const base = qualityContext(HOME_INCIDENT_DAYS);
  return {
    ...base,
    modality: { status: 'CONFIRMED' as const, value: 'HOME_WORKOUT' as const },
    training: {
      ...base.training,
      environment: { status: 'CONFIRMED' as const, value: 'HOME' as const },
      experience: { status: 'CONFIRMED' as const, value: 'BEGINNER' as const },
      sessionDurationMinutes: { status: 'CONFIRMED' as const, value: 40 },
    },
  };
}

export function homeIncidentCandidate(): GeneratedWorkoutPlanV2Candidate {
  return {
    artifactType: 'WEEKLY_PLAN',
    modality: 'HOME_WORKOUT',
    objective: 'WEIGHT_LOSS',
    secondaryObjectives: [],
    title: 'Treino em casa: três dias',
    progression: [],
    substitutions: [],
    adaptationRules: [
      'Mantenha a técnica confortável. Interrompa se surgir dor.',
    ],
    safetyFlags: [],
    sessions: HOME_INCIDENT_DAYS.map((weekday, index) => {
      const key = `home-${index}`;
      const movements: readonly Pick<
        StrengthActivity,
        'name' | 'movementPattern' | 'publicIdentity' | 'instruction'
      >[] = [
        {
          name: 'Agachamento livre',
          movementPattern: 'SQUAT',
          publicIdentity: {
            plane: 'SAGITTAL',
            targetRegion: 'HIPS',
            bodyPosition: 'STANDING',
            jointAction: null,
          },
          instruction: 'Agache apenas na amplitude confortável.',
        },
        {
          name: 'Ponte de glúteos no chão',
          movementPattern: 'HINGE',
          publicIdentity: {
            plane: 'SAGITTAL',
            targetRegion: 'HIPS',
            bodyPosition: 'LYING',
            jointAction: 'EXTENSION',
          },
          instruction: 'Eleve o quadril com controle, sem forçar a lombar.',
        },
        {
          name: 'Flexão na parede',
          movementPattern: 'PUSH',
          publicIdentity: {
            plane: 'HORIZONTAL',
            targetRegion: 'CHEST',
            bodyPosition: 'STANDING',
            jointAction: null,
          },
          instruction:
            'Apoie as mãos na parede e flexione os braços com controle.',
        },
        {
          name: 'Prancha com joelhos apoiados',
          movementPattern: 'CORE',
          publicIdentity: {
            plane: 'SAGITTAL',
            targetRegion: 'TRUNK',
            bodyPosition: 'KNEELING',
            jointAction: null,
          },
          instruction: 'Mantenha o tronco alinhado e respire sem prender o ar.',
        },
      ];
      const activities = movements.map(
        (movement, n): StrengthActivity => ({
          ...strength(`${key}-activity-${n}`),
          ...movement,
          sets: 3,
          restSeconds: 60,
          repetitions: n === 3 ? '20-30 s' : '8-12',
          intensity: 'LIGHT',
          prescription: {
            execution: {
              kind: n === 3 ? 'SECONDS' : 'COUNT',
              minimum: n === 3 ? 20 : 8,
              maximum: n === 3 ? 30 : 12,
              perSide: false,
              alternating: false,
            },
            load: null,
            effort: { kind: 'RPE', value: 4 },
            enduranceMetrics: [],
          },
        }),
      );
      const base = qualitySession(key);
      return {
        ...base,
        weekday,
        sequence: index + 1,
        label: 'Corpo inteiro em casa',
        estimatedDurationMinutes: 40,
        blocks: base.blocks.map((block) =>
          block.type === 'STRENGTH'
            ? { ...block, estimatedDurationMinutes: 30, activities }
            : {
                ...block,
                estimatedDurationMinutes: 5,
                activities: [
                  {
                    activityKey: `${key}-${block.type}`,
                    name: 'Caminhada leve no espaço disponível',
                    kind: 'ENDURANCE' as const,
                    mode: 'WALK' as const,
                    source: 'MODEL_GENERATED' as const,
                    movementPattern: 'LOCOMOTION' as const,
                    equipment: ['BODYWEIGHT' as const],
                    instruction:
                      'Caminhe em ritmo confortável, sem obstáculos.',
                    alerts: [],
                    appliedConstraintCodes: [],
                    intensity: 'CONVERSATIONAL' as const,
                    durationMinutes: 5,
                    distanceKm: null,
                  },
                ],
              },
        ),
      };
    }),
  };
}
