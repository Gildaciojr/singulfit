import { explicitlySharedDay } from './dated-workout-sessions';
import type { WorkoutWeekday } from '@prisma/client';
import type { OpenAIJsonSchema } from '../../ai/interfaces/openai.interface';
import type { WorkoutPlanningContext } from './workout-planning-context.contract';
import type { WorkoutPlanningStrategy } from './workout-planning-strategy.contract';
import type { WorkoutReadinessField } from './workout-planning-artifact.contract';
import type {
  WorkoutDraftActivityV14,
  WorkoutClockV14,
} from './workout-v14.contract';
import { WORKOUT_DRAFT_V14_SCHEMA } from './workout-v14.schema';

type Schema = Readonly<Record<string, unknown>>;
/** A proposal, never a confirmed profile fact; scoped to safe beginner HOME. */
export function withWeeklyDurationProposal(
  context: WorkoutPlanningContext,
): WorkoutPlanningContext {
  if (
    context.training.sessionDurationMinutes.status !== 'NOT_SET' ||
    context.modality.status === 'NOT_SET' ||
    context.modality.value !== 'HOME_WORKOUT' ||
    context.training.environment.status !== 'CONFIRMED' ||
    context.training.environment.value !== 'HOME' ||
    // Unknown experience is planned as beginner-conservative; a confirmed
    // intermediate/advanced athlete still needs a declared duration.
    (context.training.experience.status !== 'NOT_SET' &&
      (context.training.experience.status !== 'CONFIRMED' ||
        context.training.experience.value !== 'BEGINNER')) ||
    context.safetySignals.length ||
    context.movementConstraints.length
  )
    return context;
  return Object.freeze({
    ...context,
    training: Object.freeze({
      ...context.training,
      sessionDurationMinutes: Object.freeze({
        status: 'INFERRED' as const,
        value: 20,
      }),
    }),
    resolvedFacts: Object.freeze({
      ...context.resolvedFacts,
      sessionDurationMinutes: Object.freeze({
        value: 20,
        status: 'INFERRED' as const,
        source: 'SAFE_INFERENCE' as const,
        confidence: 'MEDIUM' as const,
      }),
    }),
  });
}
/** A proposal, never a confirmed profile fact: the user's own confirmed
 * training days imply how many weekly sessions fit their routine. */
export function withWeeklyFrequencyFromAvailableDays(
  context: WorkoutPlanningContext,
): WorkoutPlanningContext {
  const days = context.training.availableTrainingDays;
  if (context.training.weeklyFrequency.status !== 'NOT_SET') return context;
  const confirmedDays =
    days.status === 'CONFIRMED' &&
    days.value.length >= 1 &&
    days.value.length <= 7 &&
    new Set(days.value).size === days.value.length;
  // Without any day information, a single weekly session is not a plan.
  // Three sessions is a conservative, adjustable start (disclosed to the user).
  if (!confirmedDays && days.status !== 'NOT_SET') return context;
  if (!confirmedDays && context.safetySignals.length) return context;
  const value = confirmedDays ? days.value.length : 3;
  const source = confirmedDays
    ? ('SAFE_INFERENCE' as const)
    : ('CONSERVATIVE_DEFAULT' as const);
  return Object.freeze({
    ...context,
    training: Object.freeze({
      ...context.training,
      weeklyFrequency: Object.freeze({ status: 'INFERRED' as const, value }),
    }),
    resolvedFacts: Object.freeze({
      ...context.resolvedFacts,
      weeklyFrequency: Object.freeze({
        value,
        status: 'INFERRED' as const,
        source,
        confidence: confirmedDays ? ('MEDIUM' as const) : ('LOW' as const),
      }),
    }),
  });
}
/** V15 admission proposals. Order matters: frequency first, then duration. */
export function withWeeklyFactProposals(
  context: WorkoutPlanningContext,
): WorkoutPlanningContext {
  return withWeeklyDurationProposal(
    withWeeklyFrequencyFromAvailableDays(context),
  );
}
export type WorkoutWeeklyMissingField = Extract<
  WorkoutReadinessField,
  'SESSION_DURATION' | 'OBJECTIVE' | 'WEEKLY_FREQUENCY'
>;
/** Single source of the V15 blueprint admission rule. */
export function weeklyBlueprintMissingFields(
  strategy: WorkoutPlanningStrategy,
): readonly WorkoutWeeklyMissingField[] {
  const duration = strategy.sessionDurationMinutes;
  const missing: WorkoutWeeklyMissingField[] = [];
  if (
    duration.status === 'NOT_SET' ||
    !Number.isFinite(duration.value) ||
    duration.value < 5
  )
    missing.push('SESSION_DURATION');
  if (strategy.objective.status === 'NOT_SET') missing.push('OBJECTIVE');
  if (
    !Number.isInteger(strategy.sessionCount) ||
    strategy.sessionCount < 1 ||
    strategy.sessionCount > 7
  )
    missing.push('WEEKLY_FREQUENCY');
  return Object.freeze(missing);
}
export class WorkoutWeeklyFactsRequiredError extends Error {
  constructor(readonly missingFields: readonly WorkoutWeeklyMissingField[]) {
    super('WORKOUT_WEEKLY_AUTHORIZED_FACTS_REQUIRED');
    this.name = 'WorkoutWeeklyFactsRequiredError';
  }
}
export type WeeklyPhase = 'warmup' | 'main' | 'cooldown';
/** Mirrors the deterministic validator rules (KNEE_LOAD, OVERHEAD, SPINAL_LOAD,
 * ENDURANCE name/mode) as plain statements in the model input. It never relaxes
 * a validation: every rule is still enforced after generation. */
export function workoutWeeklyModelRules(
  constraints: WorkoutPlanningContext['movementConstraints'],
): readonly string[] {
  const codes = new Set(constraints.map((c) => c.code));
  return Object.freeze([
    ...(codes.has('KNEE_LOAD')
      ? [
          'KNEE_LOAD: nenhuma atividade pode ter movementPattern SQUAT (leg press, hack e agachamento em máquina também são SQUAT) nem nome com agachamento, lunge, salto ou corrida; use HINGE, PUSH, PULL, CORE ou MOBILITY.',
        ]
      : []),
    ...(codes.has('OVERHEAD')
      ? [
          'OVERHEAD: sem desenvolvimento, overhead ou snatch no nome e sem PUSH com publicIdentity.plane VERTICAL.',
        ]
      : []),
    ...(codes.has('SPINAL_LOAD')
      ? [
          'SPINAL_LOAD: sem levantamento terra/deadlift no nome e sem HINGE com BARBELL, DUMBBELL ou KETTLEBELL.',
        ]
      : []),
    ...(constraints.length > 0
      ? [
          'Esforço com restrição: use RIR entre 4 e 6 (ou RPE até 5), nunca acima de RIR 6; RIR 10 não tem estímulo útil. Ajuste carga e repetições para que a série seja realmente trabalhada dentro desse intervalo.',
        ]
      : []),
    'ENDURANCE: o nome deve concordar com mode (WALK só caminhada, nunca corrida ou trote; RUN corrida; CYCLE bicicleta); nunca escreva dois modos no nome, como "corrida ou caminhada" ou "séries de corrida com recuperação caminhando". Para intervalado de corrida e caminhada, use duas atividades ENDURANCE no mesmo bloco: uma RUN chamada "Corrida ..." e outra WALK chamada "Caminhada ...".',
    'Se houver targetSeconds, planeje a sessão inteira para esse tempo, com margem de no máximo 60 segundos abaixo do alvo. Distribua toda a duração entre atividades, pausas e transições reais dentro dos limites por fase. Para SEQUENTIAL com repetições, reserve o tempo plausível de execução e pausas no budgetSeconds. Para atividades cronometradas, os segundos das doses e voltas determinam o tempo, independentemente do orçamento. Para CrossFit com vários movimentos, use AMRAP com ritmo confortável e pausas livres dentro do tempo principal, ou EMOM apenas quando ciclos × movimentos × 60 couber exatamente. Em AMRAP e FOR_TIME o número de voltas efetivamente concluídas é desconhecido: mantenha change=0 em todas as progressões, inclusive das atividades. Se o reparo apontar progressão inválida, preserve o relógio e remova apenas a progressão inválida. INTERVAL exige um único movimento TIMED. Por exemplo, para 30 minutos: 300 s de aquecimento + 1320 s de parte principal + 180 s de volta à calma. Use as fases do slot e confira a soma antes de responder. Não aumente intensidade nem volume além do nível autorizado.',
    'Nomeie cada exercício em português cotidiano com o movimento e, se necessário, o apoio ou equipamento. Use flexão com joelhos no chão, por exemplo. Explique técnica e adaptações na instrução. Evite combinar nomes de variações diferentes.',
    'Orçamento de tempo: em cada bloco, a soma dos tempos deve ser menor ou igual a budgetSeconds do bloco. Atividade TIMED ou ENDURANCE conta seconds (por rodada quando format=ROUNDS, multiplicado por rounds); atividade RESISTANCE conta (sets - 1) x restSeconds mais sets x dose máxima quando a dose é em SEGUNDOS (dobrado por lado). No aquecimento e na volta à calma use poucas atividades curtas, com 1 série e restSeconds até 15. Corrida ou caminhada contínua usa format SEQUENTIAL com seconds menor ou igual a budgetSeconds, e a soma dos blocos da sessão não passa de maximumSeconds.',
    'Progressão: em state PROGRESS o aumento (change) deve ser no máximo 10% da base, que é a soma da métrica nas atividades do escopo vezes os ciclos; em um exercício isolado com 3 a 5 séries nenhum aumento inteiro de séries cabe em 10%, então use state MAINTAIN com change 0 e descreva a condição de progressão em texto. Só uma progressão por escopo pode ter change diferente de 0. Com restrição física ou sinal de segurança o teto é 0%: nunca use PROGRESS.',
    'Textos públicos: escreva frases completas; weeklyRationale até 350 caracteres e rationale e recovery até 250 (acima de 500 o texto é cortado no meio da frase e chega assim ao cliente).',
    'Escolha os exercícios para o cliente e explique como fazer cada movimento em linguagem cotidiana. Aproveite a descrição do espaço e dos objetos disponíveis. Se um aparelho for desconhecido, escolha uma alternativa com os recursos conhecidos. Só peça uma descrição simples se isso mudar a segurança ou a viabilidade da sessão.',
  ]);
}
export interface WorkoutWeeklyBlueprint {
  readonly version: 15;
  readonly modality: WorkoutPlanningStrategy['modality'];
  readonly objective: string;
  readonly equipment: WorkoutPlanningStrategy['authorizedEquipment'];
  readonly targeted: boolean;
  readonly requestText: string;
  readonly facts: Readonly<{
    experience: WorkoutPlanningStrategy['experience'];
    environment: WorkoutPlanningStrategy['environment'];
    restrictions: WorkoutPlanningContext['movementConstraints'];
    safetySignals: WorkoutPlanningContext['safetySignals'];
    currentRunningDistanceKm: WorkoutPlanningContext['training']['currentRunningDistanceKm'];
    targetDistanceKm: WorkoutPlanningContext['training']['targetDistanceKm'];
    /** Backend-owned validator rules, stated so the model avoids them. Optional: archived blueprints predate it. */
    readonly rules?: readonly string[];
  }>;
  readonly slots: readonly {
    readonly modality?: import('./dated-workout-sessions').DatedWorkoutSession['modality'];
    readonly equipment?: WorkoutPlanningStrategy['authorizedEquipment'];
    readonly date?: string;
    readonly key: string;
    readonly weekday: WorkoutWeekday | null;
    readonly maximumSeconds: number;
    readonly targetSeconds?: number;
    readonly focus: readonly string[];
    readonly phases: Readonly<Partial<Record<WeeklyPhase, number>>>;
  }[];
}
export interface WeeklyProgramBlock {
  readonly budgetSeconds: number;
  readonly clock:
    | Exclude<
        WorkoutClockV14,
        { allocationSeconds: number | null } | { capSeconds: number }
      >
    | { readonly format: 'SEQUENTIAL' }
    | { readonly format: 'ROUNDS'; readonly rounds: number }
    | { readonly format: 'AMRAP' }
    | { readonly format: 'FOR_TIME'; readonly rounds: number };
  readonly activities: readonly WorkoutDraftActivityV14[];
}
export interface WorkoutWeeklyProgram {
  readonly draftVersion: 15;
  readonly title: string;
  readonly slots: Readonly<
    Record<
      string,
      {
        readonly label: string;
        readonly rationale: string;
        readonly recovery: string;
        readonly warmup?: WeeklyProgramBlock;
        readonly main: WeeklyProgramBlock;
        readonly cooldown?: WeeklyProgramBlock;
      }
    >
  >;
  readonly weeklyDesign: 'VARIED' | 'REPEATED_PRACTICE';
  readonly weeklyRationale: string;
  readonly adaptationRules: readonly string[];
}
export function buildWorkoutWeeklyBlueprint(
  context: WorkoutPlanningContext,
  strategy: WorkoutPlanningStrategy,
  requestText = '',
): WorkoutWeeklyBlueprint {
  const missing = weeklyBlueprintMissingFields(strategy);
  if (missing.length) throw new WorkoutWeeklyFactsRequiredError(missing);
  // Type narrowing only; weeklyBlueprintMissingFields already rejected these.
  const duration = strategy.sessionDurationMinutes;
  if (duration.status === 'NOT_SET')
    throw new WorkoutWeeklyFactsRequiredError(['SESSION_DURATION']);
  if (strategy.objective.status === 'NOT_SET')
    throw new WorkoutWeeklyFactsRequiredError(['OBJECTIVE']);
  const scheduled = context.training.scheduledTrainingDays;
  const available = context.training.availableTrainingDays;
  const days = (
    scheduled?.status === 'CONFIRMED'
      ? scheduled.value
      : available.status === 'CONFIRMED' &&
          available.value.length === strategy.sessionCount
        ? available.value
        : null
  ) as readonly WorkoutWeekday[] | null;
  if (
    days &&
    (days.length !== strategy.sessionCount ||
      (new Set(days).size !== days.length &&
        !explicitlySharedDay(context.datedSessions, days)))
  )
    throw new Error('WORKOUT_WEEKLY_CALENDAR_CONFLICT');
  const seconds = Math.floor(duration.value * 60);
  const targeted = context.mutation?.kind === 'EXERCISE_SUBSTITUTION';
  const normalized = requestText
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase();
  const clauses = [
    ...normalized.matchAll(
      /(?:^|[;:.,])\s*(?:sessao\s+)?([a-g1-7])\s*(?:[:=-]\s*|\s+)([^;:.,]+)/gu,
    ),
  ];
  const explicitSplit =
    clauses.length === strategy.sessionCount &&
    clauses.every(
      (c, i) => c[1] === String(i + 1) || c[1] === String.fromCharCode(97 + i),
    );
  const focus = (clause: string): string[] =>
    ['CHEST', 'BACK', 'BICEPS', 'TRICEPS', 'LEGS']
      .filter((name, index) =>
        [
          /\bpeito\b/u,
          /\bcostas\b/u,
          /\bbiceps\b/u,
          /\btriceps\b/u,
          /\bpernas\b/u,
        ][index].test(clause),
      )
      .map(String);
  const warmup = Math.min(300, Math.floor(seconds * 0.2));
  const cooldown = Math.max(60, Math.min(180, Math.floor(seconds * 0.1)));
  return Object.freeze({
    version: 15,
    modality: strategy.modality,
    objective: strategy.objective.value,
    equipment: Object.freeze([...strategy.authorizedEquipment]),
    targeted,
    requestText,
    facts: Object.freeze({
      experience: strategy.experience,
      environment: strategy.environment,
      restrictions: context.movementConstraints,
      safetySignals: context.safetySignals,
      currentRunningDistanceKm: context.training.currentRunningDistanceKm,
      targetDistanceKm: context.training.targetDistanceKm,
      rules: workoutWeeklyModelRules(context.movementConstraints),
    }),
    slots: Object.freeze(
      Array.from({ length: targeted ? 1 : strategy.sessionCount }, (_, i) =>
        Object.freeze({
          key: `session_${i + 1}`,
          ...context.datedSessions?.[i],
          weekday: days?.[i] ?? null,
          maximumSeconds: seconds,
          ...(duration.status === 'CONFIRMED' &&
          !targeted &&
          !context.safetySignals.length &&
          !context.movementConstraints.length
            ? { targetSeconds: seconds }
            : {}),
          focus: Object.freeze(
            explicitSplit ? focus(clauses[i]?.[2] ?? '') : [],
          ),
          // These are upper bounds, not invented exercise durations or cadence.
          phases: Object.freeze(
            targeted
              ? { main: seconds }
              : { warmup, main: seconds - warmup - cooldown, cooldown },
          ),
        }),
      ),
    ),
  });
}
const obj = (properties: Readonly<Record<string, Schema>>): Schema => ({
  type: 'object',
  properties,
  required: Object.keys(properties),
  additionalProperties: false,
});
const integer = (minimum: number, maximum: number): Schema => ({
  type: 'integer',
  minimum,
  maximum,
});
const text: Schema = { type: 'string', minLength: 1, maxLength: 500 };
const enumeration = (values: readonly string[]): Schema => ({
  type: 'string',
  enum: values,
});
function objectProperties(schema: Schema): Record<string, Schema> {
  return schema.properties as Record<string, Schema>;
}
/**
 * Same activity array; RESISTANCE.sets explains the V14 compiler rule
 * CIRCUIT_DOSE_IS_PER_ROUND. Description only: admission is unchanged.
 */
/**
 * Battery 21/10: crossfit failed PROGRESSION_PUBLIC_TEXT_INVALID because the
 * free-text condition broke projectWorkoutProgression (colon, slash, "≤",
 * > 240 chars). The compiler-authored action always projects. Describe the
 * same rule and bound the length; the projection still decides admission.
 */
export const PROGRESSION_CONDITION_DESCRIPTION =
  'Uma frase curta: de 3 palavras a 240 caracteres, só letras, números, espaços e , . % ( ) -. Sem dois-pontos, ponto e vírgula, barra, aspas ou símbolos como ≤ ≥ + ×. Não cite equipamento, carga, pace nem frequência cardíaca; nunca mande ignorar dor. Ex.: Após duas sessões completas sem dor e com boa técnica.';
function describeProgressionCondition(array: Schema): Schema {
  const items = array.items as Schema;
  const properties = objectProperties(items);
  return {
    ...array,
    items: obj({
      ...properties,
      condition: {
        ...properties.condition,
        maxLength: 240,
        description: PROGRESSION_CONDITION_DESCRIPTION,
      },
    }),
  };
}
function describeDosePerRound(array: Schema): Schema {
  const items = array.items as Schema;
  return {
    ...array,
    items: {
      anyOf: (items.anyOf as Schema[]).map((variant) => {
        const properties = objectProperties(variant);
        return (properties.kind.enum as string[])[0] === 'RESISTANCE'
          ? obj({
              ...properties,
              sets: {
                ...properties.sets,
                description:
                  'SEQUENTIAL: séries do exercício. ROUNDS/EMOM/AMRAP/FOR_TIME/INTERVAL: use 1; a dose é por rodada e o relógio repete.',
              },
            })
          : variant;
      }),
    },
  };
}
/**
 * The V2 validator requires publicIdentity on every non-ENDURANCE activity,
 * except executable TIMED locomotion. Mirror that here so the provider
 * cannot return a null identity the validator would reject.
 */
function publicIdentityVariants(properties: Record<string, Schema>): Schema[] {
  const kind = (properties.kind.enum as string[])[0];
  if (kind === 'ENDURANCE') return [obj(properties)];
  const identity = (properties.publicIdentity.anyOf as Schema[]).find(
    (branch) => branch.type !== 'null',
  );
  if (!identity) return [obj(properties)];
  if (kind !== 'TIMED')
    return [obj({ ...properties, publicIdentity: identity })];
  const patterns = properties.movementPattern.enum as string[];
  return [
    obj({ ...properties, movementPattern: enumeration(['LOCOMOTION']) }),
    obj({
      ...properties,
      movementPattern: enumeration(
        patterns.filter((pattern) => pattern !== 'LOCOMOTION'),
      ),
      publicIdentity: identity,
    }),
  ];
}
// Read immutable V14 definitions, never mutate or reinterpret a V14 response.
const root = objectProperties(WORKOUT_DRAFT_V14_SCHEMA.schema);
const session = objectProperties(root.sessions.items as Schema);
const block = objectProperties(session.blocks.items as Schema);
const activityChoices = (block.activities.items as Schema).anyOf as Schema[];
export function workoutWeeklyProgramSchema(
  blueprint: WorkoutWeeklyBlueprint,
  context: WorkoutPlanningContext,
  strategy: WorkoutPlanningStrategy,
): OpenAIJsonSchema {
  const beginner =
    strategy.experience.status !== 'NOT_SET' &&
    strategy.experience.value === 'BEGINNER';
  // Same envelope the V14 compiler enforces (LIMITED_CONTEXT_EFFORT_EXCEEDS_ENVELOPE).
  const limited =
    context.safetySignals.length > 0 || context.movementConstraints.length > 0;
  const limitedEffort: Schema = {
    anyOf: [
      obj({
        kind: enumeration(['RPE']),
        value: { type: 'number', minimum: 0, maximum: 5 },
      }),
      obj({
        kind: enumeration(['RIR']),
        value: { type: 'number', minimum: 4, maximum: 10 },
      }),
      { type: 'null' },
    ],
  };
  function activities(
    phase: WeeklyPhase,
    cap: number,
    modality: WorkoutWeeklyBlueprint['modality'],
  ): Schema {
    const datedSlot = context.datedSessions?.find(
      (slot) => slot.modality === modality,
    );
    const equipment =
      datedSlot?.equipment ??
      (datedSlot?.modality === 'HOME_WORKOUT'
        ? ['BODYWEIGHT']
        : blueprint.equipment);
    const candidates = activityChoices
      .filter((a) => {
        const kind = (objectProperties(a).kind.enum as string[])[0];
        if (blueprint.targeted) return true;
        if (phase !== 'main')
          return (
            kind === 'TIMED' || kind === 'MOBILITY' || kind === 'ENDURANCE'
          );
        if (
          modality === 'RUNNING' ||
          modality === 'WALKING' ||
          modality === 'CYCLING'
        )
          return kind === 'ENDURANCE';
        return modality !== 'GYM_STRENGTH' || kind === 'RESISTANCE';
      })
      .map((a) => {
        const properties = { ...objectProperties(a) };
        properties.equipment = {
          type: 'array',
          maxItems: equipment.length,
          items: equipment.length ? enumeration(equipment) : { type: 'string' },
        };
        properties.intensity = enumeration(
          phase !== 'main' ||
            strategy.intensityPolicy.qualitativeLevel === 'LIGHT'
            ? ['LIGHT']
            : beginner
              ? ['LIGHT', 'MODERATE']
              : ['LIGHT', 'MODERATE', 'HIGH'],
        );
        properties.progression =
          phase !== 'main'
            ? {
                type: 'array',
                items: properties.progression.items as Schema,
                maxItems: 0,
              }
            : describeProgressionCondition({
                ...properties.progression,
                maxItems: 1,
              });
        if (properties.seconds)
          properties.seconds = {
            ...integer(phase === 'main' ? 15 : 30, Math.min(cap, 14400)),
            description:
              `Segundos desta atividade, dentro do orçamento TOTAL da fase (máximo ${cap} s). ` +
              'Divida o orçamento entre todas as atividades; não repita o total em cada uma.',
          };
        if (properties.mode)
          properties.mode = enumeration(
            modality === 'WALKING' ||
              (modality === 'RUNNING' && phase !== 'main')
              ? ['WALK']
              : modality === 'RUNNING'
                ? ['RUN', 'WALK']
                : modality === 'CYCLING'
                  ? ['CYCLE']
                  : phase !== 'main'
                    ? ['WALK', 'CYCLE']
                    : ['RUN', 'WALK', 'CYCLE'],
          );
        // Without evidence, a metric cannot be invented even by a repair.
        if (properties.load && !context.metricEvidence?.length)
          properties.load = { type: 'null' };
        if (limited && properties.effort) properties.effort = limitedEffort;
        return properties;
      })
      .flatMap((properties) => publicIdentityVariants(properties));
    const bounded =
      modality === 'RUNNING' && phase === 'main'
        ? candidates.flatMap((candidate) => {
            const properties = objectProperties(candidate);
            const named = (prefix: string): Schema =>
              properties.name
                ? { ...properties.name, pattern: `^${prefix}` }
                : properties.name;
            const walking = obj({
              ...properties,
              name: named('Caminhada'),
              mode: {
                ...enumeration(['WALK']),
                description:
                  'WALK é somente para caminhar. Nunca declare um trecho de corrida como WALK.',
              },
              distanceKm: { type: 'null' },
            });
            const capacity = context.training.currentRunningDistanceKm;
            if (capacity.status !== 'CONFIRMED' || capacity.value <= 0)
              return [walking];
            const effort = obj({
              kind: enumeration(['RPE']),
              value: { type: 'number', minimum: 1, maximum: 5 },
            });
            return [
              walking,
              obj({
                ...properties,
                name: named('Corrida'),
                mode: enumeration(['RUN']),
                seconds: {
                  ...integer(15, 120),
                  description:
                    'Um único trecho de corrida de até 120 s. Para somar mais corrida, use clock ROUNDS no main (ex.: rounds 6, corrida 60 s e caminhada 90 s).',
                },
                distanceKm: { type: 'null' },
                effort,
              }),
              obj({
                ...properties,
                name: named('Corrida'),
                mode: enumeration(['RUN']),
                distanceKm: {
                  type: 'number',
                  minimum: 0.001,
                  maximum: capacity.value,
                },
                effort,
              }),
            ];
          })
        : candidates;
    return {
      type: 'array',
      minItems: 1,
      maxItems: blueprint.targeted
        ? 1
        : phase !== 'main'
          ? 5
          : beginner
            ? 6
            : 8,
      items: { anyOf: bounded },
    };
  }
  function phaseSchema(
    phase: WeeklyPhase,
    cap: number,
    modality: WorkoutWeeklyBlueprint['modality'],
  ): Schema {
    const sequential = obj({ format: enumeration(['SEQUENTIAL']) });
    const rounds = obj({
      format: enumeration(['ROUNDS']),
      rounds: integer(1, 30),
    });
    // Each EMOM station occupies a full minute, including its rest.
    const emomOptions = Array.from({length: beginner ? 6 : 8}, (_, i) => i + 1)
      .flatMap(stations => {
        const cycles = Math.floor(cap / (stations * 60));
        return cycles >= 1 && cycles <= 60 && cap - cycles * stations * 60 <= 60
          ? [`${stations} estações × ${cycles} voltas`] : [];
      });
    const clocks =
      phase !== 'main' || blueprint.targeted
        ? [sequential]
        : modality === 'CROSSFIT'
          ? [
              rounds,
              obj({ format: enumeration(['AMRAP']) }),
              obj({
                format: enumeration(['FOR_TIME']),
                rounds: integer(1, 30),
              }),
              obj({
                format: enumeration(['EMOM']),
                cycles: {
                  ...integer(1, 60),
                  description:
                     `Conte 1 minuto por atividade, incluindo execução e pausa. cycles é o número de voltas completas, nunca o total de minutos quando há várias estações. Se o cliente solicitar EMOM, respeite esse formato. Em um reparo de EMOM, preserve o formato e ajuste as estações e voltas ao tempo disponível. Não misture instruções de AMRAP e EMOM. Para preencher este bloco: ${emomOptions.join('; ') || 'escolha outro formato'}. Cada dose por estação cabe em 60 segundos. Preserve o nível e escolha outro formato se nenhuma combinação for adequada.`,
                },
              }),
              obj({
                format: enumeration(['INTERVAL']),
                rounds: integer(1, 30),
                recoverySeconds: integer(15, 600),
              }),
            ]
          : [sequential, rounds];
    const repeated = clocks.some((c) => c !== sequential);
    return obj({
      budgetSeconds: {
        ...integer(60, cap),
        description:
          `Orçamento TOTAL deste bloco, no máximo ${cap} segundos. ` +
          'A soma de execução, lados, séries, pausas e rodadas deve caber neste valor.',
      },
      clock: { anyOf: clocks },
      activities: repeated
        ? describeDosePerRound(activities(phase, cap, modality))
        : activities(phase, cap, modality),
    });
  }
  const definitions: Record<string, Schema> = {};
  const slots = Object.fromEntries(
    blueprint.slots.map((slot) => [
      slot.key,
      obj({
        label: text,
        rationale: text,
        recovery: text,
        ...Object.fromEntries(
          Object.entries(slot.phases).map(([phase, cap]) => [
            phase,
            (() => {
              const key = slot.modality ? slot.key + phase : phase;
              definitions[key] = phaseSchema(
                phase as WeeklyPhase,
                cap,
                slot.modality ?? blueprint.modality,
              );
              return { $ref: `#/$defs/${key}` };
            })(),
          ]),
        ),
      }),
    ]),
  );
  return {
    name: 'workout_weekly_program_v15',
    schema: {
      ...obj({
        draftVersion: { type: 'integer', enum: [15] },
        title: text,
        slots: obj(slots),
        weeklyDesign: enumeration(['VARIED', 'REPEATED_PRACTICE']),
        weeklyRationale: text,
        adaptationRules: {
          type: 'array',
          items: text,
          minItems: 1,
          maxItems: Math.max(1, 10 - blueprint.slots.length),
        },
      }),
      $defs: definitions,
    },
  };
}
/** Expand only our local, acyclic definitions for the existing strict validator.
 * External references and recursion fail closed; no network/schema dependency.
 */
export function resolveWeeklyProgramSchema(
  schema: OpenAIJsonSchema,
): Readonly<Record<string, unknown>> {
  const definitions = schema.schema.$defs as Readonly<Record<string, unknown>>;
  function expand(value: unknown, depth = 0): unknown {
    if (depth > 40) throw new Error('WEEKLY_SCHEMA_REFERENCE_DEPTH');
    if (Array.isArray(value)) return value.map((v) => expand(v, depth + 1));
    if (!value || typeof value !== 'object') return value;
    const node = value as Readonly<Record<string, unknown>>;
    if (typeof node.$ref === 'string') {
      const key =
        /^#\/\$defs\/((?:session_[1-7])?(?:warmup|main|cooldown))$/u.exec(
          node.$ref,
        )?.[1];
      if (!key || !definitions[key])
        throw new Error('WEEKLY_SCHEMA_REFERENCE_INVALID');
      return expand(definitions[key], depth + 1);
    }
    return Object.fromEntries(
      Object.entries(node)
        .filter(([key]) => key !== '$defs')
        .map(([key, child]) => [key, expand(child, depth + 1)]),
    );
  }
  return expand(schema.schema) as Readonly<Record<string, unknown>>;
}
/** Unbound descriptor: only the engine's fact-bound schema is executable. */
export const WORKOUT_WEEKLY_PROGRAM_V15_DESCRIPTOR: OpenAIJsonSchema = {
  name: 'workout_weekly_program_v15',
  schema: obj({
    draftVersion: { type: 'integer', enum: [15] },
    slots: obj({}),
  }),
};
