import type { WorkoutWeekday } from '@prisma/client';
import { FitnessGoal } from '@prisma/client';
import {
  knownDatum,
  routingSnapshot,
} from '../../conversation/tests/conversation-routing.fixtures';
import { WorkoutPlanningContextBuilder } from './workout-planning-context.builder';
import type { WorkoutPlanningContext } from './workout-planning-context.contract';
import type {
  WorkoutDraftActivityV14,
  WorkoutPlanDraftV14,
} from './workout-v14.contract';
import type { WorkoutActivityBase } from './workout-plan-v2.contract';

export const V14_SCENARIOS = [
  'HOME',
  'GYM_SPLIT',
  'GYM_BEGINNER',
  'CROSSFIT',
  'RUNNING',
  'WALKING',
] as const;
export type V14Scenario = (typeof V14_SCENARIOS)[number];
export function v14Resistance(
  name: string,
  movementPattern: WorkoutActivityBase['movementPattern'],
  sets = 3,
  gym = false,
): WorkoutDraftActivityV14 {
  // Authored QA programming, not a product exercise catalog or inferred profile fact.
  const floorPush = /flexão/iu.test(name);
  const bench = /supino|crucifixo|pullover|tríceps testa/iu.test(name);
  const prone = /bruços/iu.test(name);
  const bridge = /ponte/iu.test(name);
  const unilateral = /unilateral|afundo/iu.test(name);
  const arms = /rosca|tríceps/iu.test(name);
  const cue = floorPush
    ? 'Apoie joelhos no chão, preserve o alinhamento do tronco e flexione os cotovelos com controle.'
    : bridge
      ? 'Deite no chão, flexione os joelhos e eleve o quadril sem arquear a lombar.'
      : prone
        ? 'De bruços no chão, aproxime as escápulas com movimento curto sem elevar excessivamente o tronco.'
        : movementPattern === 'HINGE'
          ? 'Leve o quadril para trás, mantenha a coluna neutra e retorne com controle.'
          : bench
            ? 'Apoie o tronco no banco e mantenha amplitude confortável e controle dos halteres.'
            : movementPattern === 'SQUAT'
              ? 'Mantenha os pés estáveis, flexione quadris e joelhos com controle e retorne sem impulso.'
              : 'Mantenha tronco estável e controle o movimento sem balanço.';
  return {
    kind: 'RESISTANCE',
    name,
    movementPattern,
    publicIdentity: {
      plane:
        movementPattern === 'PUSH' || movementPattern === 'PULL'
          ? 'HORIZONTAL'
          : 'SAGITTAL',
      targetRegion: arms
        ? 'ELBOWS'
        : movementPattern === 'PUSH'
          ? 'CHEST'
          : movementPattern === 'PULL'
            ? 'BACK'
            : 'HIPS',
      bodyPosition: floorPush
        ? 'KNEELING'
        : prone
          ? 'PRONE'
          : bench || bridge
            ? 'LYING'
            : 'STANDING',
      jointAction: arms
        ? /tríceps/iu.test(name)
          ? 'EXTENSION'
          : 'FLEXION'
        : null,
    },
    equipment:
      gym && !floorPush
        ? bench
          ? ['DUMBBELL', 'BENCH']
          : ['DUMBBELL']
        : ['BODYWEIGHT'],
    instruction: `${cue} Interrompa diante de dor; reduza a amplitude se necessário.`,
    alerts: [],
    intensity: 'MODERATE',
    effort: { kind: 'RPE', value: 6 },
    progression: [],
    sets,
    dose: {
      unit: 'COUNT',
      minimum: 8,
      maximum: 12,
      laterality: unilateral ? 'PER_SIDE' : 'BILATERAL',
    },
    restSeconds: gym && !arms ? 90 : 60,
    load: null,
  };
}
function timed(name: string, seconds: number): WorkoutDraftActivityV14 {
  return {
    kind: 'TIMED',
    name,
    movementPattern: 'LOCOMOTION',
    publicIdentity: {
      plane: 'SAGITTAL',
      targetRegion: 'WHOLE_BODY',
      bodyPosition: 'STANDING',
      jointAction: null,
    },
    instruction:
      'Movimente-se com conforto, mantendo respiração controlada e sem dor.',
    alerts: [],
    progression: [],
    seconds,
    intensity: 'LIGHT',
    effort: { kind: 'RPE', value: 3 },
    equipment: ['BODYWEIGHT'],
  };
}
function endurance(
  mode: 'RUN' | 'WALK',
  seconds: number,
): WorkoutDraftActivityV14 {
  const base = timed(
    mode === 'RUN' ? 'Corrida confortável' : 'Caminhada leve',
    seconds,
  );
  return {
    ...base,
    kind: 'ENDURANCE',
    name: mode === 'RUN' ? 'Corrida confortável' : 'Caminhada leve',
    mode,
    seconds,
    distanceKm: mode === 'RUN' ? 1 : null,
    instruction:
      mode === 'RUN'
        ? 'Ritmo de conversa, sem meta de pace. Pare no limite de distância ou no teto de tempo, o que ocorrer primeiro; caminhe se precisar. Não force completar a distância.'
        : 'Caminhe em ritmo confortável, conseguindo conversar. Sem corrida.',
  };
}
export function v14Fixture(scenario: V14Scenario): {
  context: WorkoutPlanningContext;
  draft: WorkoutPlanDraftV14;
} {
  const modality =
    scenario === 'GYM_SPLIT' || scenario === 'GYM_BEGINNER'
      ? 'GYM_STRENGTH'
      : scenario === 'HOME'
        ? 'HOME_WORKOUT'
        : scenario;
  const days: WorkoutWeekday[] =
    scenario === 'GYM_BEGINNER' || scenario === 'RUNNING'
      ? ['TUESDAY', 'THURSDAY', 'SATURDAY']
      : ['MONDAY', 'WEDNESDAY', 'FRIDAY'];
  const profile = routingSnapshot();
  const goal =
    scenario === 'HOME'
      ? FitnessGoal.WEIGHT_LOSS
      : scenario === 'GYM_SPLIT'
        ? FitnessGoal.MUSCLE_GAIN
        : FitnessGoal.MAINTENANCE;
  const snapshot = {
    ...profile,
    training: { ...profile.training, primaryGoal: knownDatum(goal) },
    nutrition: { ...profile.nutrition, primaryGoal: knownDatum(goal) },
  };
  const base = new WorkoutPlanningContextBuilder().build({
    snapshot,
    artifactType: 'WEEKLY_PLAN',
    modality,
    referenceDate: new Date('2026-10-16T12:00:00Z'),
    recognizedContext: {},
  });
  const duration =
    scenario === 'HOME'
      ? 35
      : scenario === 'GYM_SPLIT'
        ? 50
        : scenario === 'GYM_BEGINNER'
          ? 40
          : scenario === 'WALKING'
            ? 25
            : 30;
  const requested: WorkoutPlanningContext = {
    ...base,
    modality: { status: 'CONFIRMED', value: modality },
    profile: {
      ...base.profile,
      activityLevel:
        scenario === 'WALKING'
          ? { status: 'CONFIRMED', value: 'SEDENTARY' }
          : base.profile.activityLevel,
    },
    training: {
      ...base.training,
      objective: {
        status: 'CONFIRMED',
        value:
          scenario === 'GYM_SPLIT'
            ? 'HYPERTROPHY'
            : scenario === 'GYM_BEGINNER'
              ? 'STRENGTH'
              : scenario === 'RUNNING'
                ? 'COMPLETE_DISTANCE'
                : scenario === 'WALKING'
                  ? 'GENERAL_HEALTH'
                  : scenario === 'HOME'
                    ? 'WEIGHT_LOSS'
                    : 'CONDITIONING',
      },
      secondaryObjectives: { status: 'CONFIRMED', value: [] },
      experience: {
        status: 'CONFIRMED',
        value: scenario === 'GYM_SPLIT' ? 'INTERMEDIATE' : 'BEGINNER',
      },
      environment: {
        status: 'CONFIRMED',
        value: scenario.startsWith('GYM')
          ? 'LIMITED_GYM'
          : scenario === 'RUNNING'
            ? 'STREET'
            : scenario === 'WALKING'
              ? 'OUTDOOR'
              : 'HOME',
      },
      equipment: {
        status: scenario === 'HOME' ? 'INFERRED' : 'CONFIRMED',
        value: scenario.startsWith('GYM')
          ? ['DUMBBELL', 'BARBELL', 'BENCH', 'BODYWEIGHT']
          : ['BODYWEIGHT'],
      },
      sessionDurationMinutes: { status: 'CONFIRMED', value: duration },
      weeklyFrequency: { status: 'CONFIRMED', value: 3 },
      scheduledTrainingDays: { status: 'CONFIRMED', value: days },
      currentRunningDistanceKm:
        scenario === 'RUNNING'
          ? { status: 'CONFIRMED', value: 1 }
          : { status: 'NOT_SET' },
      targetDistanceKm:
        scenario === 'RUNNING'
          ? { status: 'CONFIRMED', value: 5 }
          : { status: 'NOT_SET' },
    },
    safetySignals: [],
    movementConstraints: [],
    metricEvidence: [],
  };
  // Resolve once through the production builder. Never overwrite an already
  // resolved context: its provenance must describe the effective scenario.
  const context = new WorkoutPlanningContextBuilder().build({
    snapshot: {
      ...snapshot,
      physical: {
        ...snapshot.physical,
        activityLevel: knownDatum(
          scenario === 'WALKING' ? 'SEDENTARY' : 'MODERATE',
        ),
      },
      restrictions: {
        ...snapshot.restrictions,
        physicalLimitations: knownDatum([]),
      },
    },
    artifactType: 'WEEKLY_PLAN',
    modality,
    referenceDate: new Date(requested.referenceDate),
    recognizedContext: {
      ...requested.training,
      modality: requested.modality,
      scheduledTrainingDays: days,
    },
  });
  const split: Array<
    Array<readonly [string, WorkoutActivityBase['movementPattern']]>
  > = [
    [
      ['Supino com halteres', 'PUSH'],
      ['Supino inclinado com halteres', 'PUSH'],
      ['Crucifixo com halteres', 'PUSH'],
      ['Tríceps testa com halteres', 'PUSH'],
      ['Extensão de tríceps com halteres', 'PUSH'],
    ],
    [
      ['Remada curvada com halteres', 'PULL'],
      ['Remada unilateral com halteres', 'PULL'],
      ['Pullover com halter', 'PULL'],
      ['Rosca direta com halteres', 'PULL'],
      ['Rosca martelo com halteres', 'PULL'],
    ],
    [
      ['Agachamento com halter', 'SQUAT'],
      ['Levantamento romeno com halteres', 'HINGE'],
      ['Afundo com halteres', 'SQUAT'],
      ['Elevação de panturrilhas', 'OTHER'],
    ],
  ];
  const sessions = days.map(
    (weekday, index): WorkoutPlanDraftV14['sessions'][number] => {
      const cardio = scenario === 'RUNNING' || scenario === 'WALKING';
      const warmSeconds = scenario === 'WALKING' ? 180 : 300;
      const warm: WorkoutPlanDraftV14['sessions'][number]['blocks'][number] = {
        type: 'WARM_UP',
        title: 'Preparação gradual',
        clock: { format: 'SEQUENTIAL', allocationSeconds: null },
        activities: [
          cardio
            ? endurance('WALK', warmSeconds)
            : timed('Marcha leve no lugar', warmSeconds),
        ],
      };
      const cool: typeof warm = {
        type: 'COOLDOWN',
        title: 'Desaceleração e recuperação',
        clock: { format: 'SEQUENTIAL', allocationSeconds: null },
        activities: [
          cardio
            ? endurance('WALK', warmSeconds)
            : timed('Marcha leve e relaxamento', warmSeconds),
        ],
      };
      let main: Array<typeof warm>;
      if (scenario === 'RUNNING')
        main = [
          {
            type: 'ENDURANCE',
            title: 'Corrida até a capacidade conhecida, com teto de tempo',
            clock: { format: 'FOR_TIME', rounds: 1, capSeconds: 600 },
            activities: [endurance('RUN', 600)],
          },
          {
            type: 'RECOVERY',
            title: 'Caminhada confortável',
            clock: { format: 'SEQUENTIAL', allocationSeconds: null },
            activities: [endurance('WALK', 600)],
          },
        ];
      else if (scenario === 'WALKING')
        main = [
          {
            type: 'ENDURANCE',
            title: 'Caminhada contínua confortável',
            clock: { format: 'SEQUENTIAL', allocationSeconds: null },
            activities: [endurance('WALK', 1140)],
          },
        ];
      else if (scenario === 'CROSSFIT')
        main = [
          {
            type: 'CONDITIONING',
            title: 'AMRAP controlado; pausas conforme técnica',
            clock: { format: 'AMRAP', capSeconds: 1200 },
            activities: [
              v14Resistance('Agachamento livre', 'SQUAT', 1),
              v14Resistance('Flexão com joelhos no chão', 'PUSH', 1),
              v14Resistance('Ponte de glúteos', 'HINGE', 1),
            ],
          },
        ];
      else {
        const choices: Array<
          readonly [string, WorkoutActivityBase['movementPattern']]
        > =
          scenario === 'GYM_SPLIT'
            ? split[index]
            : [
                [
                  scenario === 'GYM_BEGINNER'
                    ? 'Agachamento com halter'
                    : 'Agachamento livre',
                  'SQUAT',
                ],
                ['Flexão com joelhos no chão', 'PUSH'],
                ['Remada com halteres', 'PULL'],
                ['Levantamento romeno com halteres', 'HINGE'],
              ];
        if (scenario === 'HOME')
          choices.splice(
            2,
            2,
            ['Retração escapular de bruços no chão', 'PULL'],
            ['Ponte de glúteos', 'HINGE'],
          );
        main = [
          {
            type: 'STRENGTH',
            title: 'Trabalho principal de força',
            clock: {
              format: 'SEQUENTIAL',
              allocationSeconds: (duration - 10) * 60,
            },
            activities: choices.map(([name, pattern]) => {
              const a = v14Resistance(
                name,
                pattern,
                scenario === 'GYM_BEGINNER' ? 2 : 3,
                scenario.startsWith('GYM'),
              );
              return pattern === 'OTHER'
                ? {
                    ...a,
                    publicIdentity: {
                      plane: 'SAGITTAL',
                      targetRegion: 'ANKLES',
                      bodyPosition: 'STANDING',
                      jointAction: 'EXTENSION',
                    },
                  }
                : a;
            }),
          },
        ];
      }
      return {
        weekday,
        label:
          scenario === 'GYM_SPLIT'
            ? ['Peito e tríceps', 'Costas e bíceps', 'Pernas'][index]
            : `${scenario} sessão ${index + 1}`,
        blocks: [warm, ...main, cool],
        progression: [],
      };
    },
  );
  return {
    context,
    draft: {
      draftVersion: 14,
      modality,
      objective:
        context.training.objective.status === 'NOT_SET'
          ? 'GENERAL_HEALTH'
          : context.training.objective.value,
      title: `Programa sintético ${scenario}`,
      sessions,
      progression: [
        {
          state: 'MAINTAIN',
          metric: 'WORK_SECONDS',
          change: 0,
          condition:
            'Reavaliar após completar as sessões com recuperação adequada e sem dor.',
        },
      ],
      adaptationRules: [
        'Mantenha um dia de recuperação entre sessões. Pare se houver dor ou mal-estar. Priorize técnica e regularidade.',
        'Progrida somente após tolerar a programação, mantendo uma variável por vez e respeitando o perfil.',
      ],
    },
  };
}
