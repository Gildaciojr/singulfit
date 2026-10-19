import {
  v14Fixture,
  v14Resistance,
  type V14Scenario,
} from './workout-v14.fixtures';
import {
  buildWorkoutWeeklyBlueprint,
  type WeeklyProgramBlock,
  type WorkoutWeeklyProgram,
} from './workout-weekly-program.contract';
import { WorkoutPlanningStrategyService } from './workout-planning-strategy.service';
import type { WorkoutDraftActivityV14 } from './workout-v14.contract';

/** Independently authored QA programming. Never derived from rejected provider text. */
export function weeklyProgramFixture(scenario: V14Scenario) {
  const context = v14Fixture(scenario).context;
  const strategy = new WorkoutPlanningStrategyService().build(context, 13);
  const blueprint = buildWorkoutWeeklyBlueprint(context, strategy);
  const timed = (name: string, seconds: number): WorkoutDraftActivityV14 => ({
    kind: 'TIMED',
    name,
    movementPattern: 'LOCOMOTION',
    publicIdentity: {
      plane: 'SAGITTAL',
      targetRegion: 'WHOLE_BODY',
      bodyPosition: 'STANDING',
      jointAction: null,
    },
    equipment: ['BODYWEIGHT'],
    instruction:
      'Movimente-se com conforto, respiração contínua e amplitude sem dor.',
    alerts: [],
    intensity: 'LIGHT',
    effort: { kind: 'RPE', value: 3 },
    progression: [],
    seconds,
  });
  const endurance = (
    mode: 'WALK' | 'RUN',
    seconds: number,
  ): WorkoutDraftActivityV14 => ({
    ...timed(
      mode === 'RUN' ? 'Trote confortável' : 'Caminhada de recuperação',
      seconds,
    ),
    kind: 'ENDURANCE',
    mode,
    seconds,
    distanceKm: null,
    instruction:
      mode === 'RUN'
        ? 'Corra em esforço confortável de conversa. Caminhe se houver fadiga, sem perseguir pace ou distância.'
        : 'Caminhe confortavelmente, sem corrida e sem prender a respiração.',
  });
  const preparation = (name: string, seconds: number): WeeklyProgramBlock => ({
    budgetSeconds: seconds,
    clock: { format: 'SEQUENTIAL' },
    activities: [
      scenario === 'RUNNING' || scenario === 'WALKING'
        ? endurance('WALK', seconds)
        : timed(name, seconds),
    ],
  });
  const split: ReadonlyArray<
    ReadonlyArray<readonly [string, WorkoutDraftActivityV14['movementPattern']]>
  > = [
    [
      ['Supino com halteres', 'PUSH'],
      ['Crucifixo com halteres', 'PUSH'],
      ['Tríceps testa com halteres', 'PUSH'],
    ],
    [
      ['Remada curvada com halteres', 'PULL'],
      ['Remada unilateral com halteres', 'PULL'],
      ['Rosca com halteres', 'PULL'],
    ],
    [
      ['Agachamento com halter', 'SQUAT'],
      ['Levantamento romeno com halteres', 'HINGE'],
      ['Afundo reverso com halteres', 'SQUAT'],
      ['Ponte de glúteos', 'HINGE'],
    ],
  ];
  const slots = Object.fromEntries(
    blueprint.slots.map((slot, i) => {
      const cap = slot.phases.main ?? slot.maximumSeconds;
      let main: WeeklyProgramBlock;
      if (scenario === 'RUNNING')
        main = {
          budgetSeconds: cap,
          clock: { format: 'ROUNDS', rounds: 4 },
          activities: [
            endurance('RUN', [60, 75, 90][i]),
            endurance('WALK', [90, 90, 120][i]),
          ],
        };
      else if (scenario === 'WALKING')
        main = {
          budgetSeconds: cap,
          clock: { format: 'SEQUENTIAL' },
          activities: [endurance('WALK', [900, 960, 1020][i])],
        };
      else if (scenario === 'CROSSFIT')
        main = {
          budgetSeconds: Math.min(cap, 1080),
          clock: { format: 'AMRAP' },
          activities: [
            v14Resistance('Agachamento livre', 'SQUAT', 1),
            v14Resistance('Flexão com joelhos no chão', 'PUSH', 1),
            v14Resistance('Ponte de glúteos', 'HINGE', 1),
          ],
        };
      else {
        const choices =
          scenario === 'GYM_SPLIT'
            ? split[i]
            : scenario === 'HOME'
              ? ([
                  ['Agachamento livre', 'SQUAT'],
                  ['Flexão com joelhos no chão', 'PUSH'],
                  ['Retração escapular de bruços no chão', 'PULL'],
                  ['Ponte de glúteos', 'HINGE'],
                ] as const)
              : ([
                  ['Agachamento com halter', 'SQUAT'],
                  ['Supino com halteres', 'PUSH'],
                  ['Remada com halteres', 'PULL'],
                  ['Levantamento romeno com halteres', 'HINGE'],
                ] as const);
        main = {
          budgetSeconds: Math.min(cap, scenario === 'GYM_SPLIT' ? 2400 : 1800),
          clock: { format: 'SEQUENTIAL' },
          activities: choices.map(([name, pattern]) =>
            v14Resistance(
              name,
              pattern,
              scenario === 'GYM_SPLIT' ? 3 : 2,
              scenario.startsWith('GYM'),
            ),
          ),
        };
      }
      return [
        slot.key,
        {
          label:
            scenario === 'GYM_SPLIT'
              ? ['Peito e tríceps', 'Costas e bíceps', 'Pernas'][i]
              : `Prática ${scenario} ${i + 1}`,
          rationale:
            'Preserve padrões adequados ao objetivo, dosagem tolerável e decisões específicas ao nível e ambiente.',
          recovery:
            'Intercale dias de recuperação, interrompa diante de dor e reavalie se a recuperação não for adequada.',
          warmup: preparation(
            'Mobilização ativa e preparação dos padrões principais',
            180,
          ),
          main,
          cooldown: preparation('Desaceleração leve', 120),
        },
      ];
    }),
  );
  const program: WorkoutWeeklyProgram = {
    draftVersion: 15,
    title: `Semana QA ${scenario}`,
    slots,
    weeklyDesign: scenario === 'GYM_SPLIT' ? 'VARIED' : 'REPEATED_PRACTICE',
    weeklyRationale:
      'A repetição é deliberada para consolidar técnica e tolerância, com recuperação entre os dias; as doses e o foco são ajustados quando pertinente ao objetivo e à modalidade.',
    adaptationRules: [
      'Mantenha o volume inicial até concluir as sessões sem dor e com recuperação adequada. Progrida uma variável por vez, sem inventar cargas ou capacidades.',
    ],
  };
  return { context, strategy, blueprint, program };
}
