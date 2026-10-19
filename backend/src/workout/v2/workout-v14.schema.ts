import type { OpenAIJsonSchema } from '../../ai/interfaces/openai.interface';
import { WORKOUT_MODALITY } from './workout-planning-artifact.contract';
import {
  WORKOUT_IDENTITY_PLANES,
  WORKOUT_IDENTITY_REGIONS,
  WORKOUT_IDENTITY_POSITIONS,
  WORKOUT_IDENTITY_ACTIONS,
} from './workout-plan-v2.contract';

type Schema = Readonly<Record<string, unknown>>;
const enumeration = (values: readonly string[]): Schema => ({
  type: 'string',
  enum: values,
});
const str: Schema = { type: 'string', minLength: 1, maxLength: 500 };
const number = (minimum: number, maximum: number, integer = true): Schema => ({
  type: integer ? 'integer' : 'number',
  minimum,
  maximum,
});
const array = (items: Schema, minItems = 0, maxItems = 30): Schema => ({
  type: 'array',
  items,
  minItems,
  maxItems,
});
const nullable = (schema: Schema): Schema => ({
  anyOf: [schema, { type: 'null' }],
});
const object = (properties: Readonly<Record<string, Schema>>): Schema => ({
  type: 'object',
  properties,
  required: Object.keys(properties),
  additionalProperties: false,
});
const progression = array(
  object({
    state: enumeration([
      'MAINTAIN',
      'PROGRESS',
      'REGRESS',
      'DELOAD',
      'REASSESS',
    ]),
    metric: enumeration(['SETS', 'REPETITIONS', 'WORK_SECONDS']),
    change: number(-10000, 10000, false),
    condition: str,
  }),
  0,
  5,
);
const identity = nullable(
  object({
    plane: enumeration(WORKOUT_IDENTITY_PLANES),
    targetRegion: enumeration(WORKOUT_IDENTITY_REGIONS),
    bodyPosition: enumeration(WORKOUT_IDENTITY_POSITIONS),
    jointAction: nullable(enumeration(WORKOUT_IDENTITY_ACTIONS)),
  }),
);
const equipment = [
  'BARBELL',
  'DUMBBELL',
  'KETTLEBELL',
  'MACHINE',
  'CABLE',
  'BENCH',
  'PULL_UP_BAR',
  'RESISTANCE_BAND',
  'BODYWEIGHT',
  'BIKE',
  'TREADMILL',
  'ROW_ERGOMETER',
];
const base = {
  name: str,
  movementPattern: enumeration([
    'SQUAT',
    'HINGE',
    'PUSH',
    'PULL',
    'CARRY',
    'LOCOMOTION',
    'ROTATION',
    'CORE',
    'MOBILITY',
    'OTHER',
  ]),
  publicIdentity: identity,
  equipment: array(enumeration(equipment), 0, 12),
  instruction: str,
  alerts: array(str, 0, 8),
  intensity: enumeration(['LIGHT', 'MODERATE', 'HIGH']),
  effort: nullable(
    object({ kind: enumeration(['RPE', 'RIR']), value: number(0, 10, false) }),
  ),
  progression,
};
const activities: Schema = {
  anyOf: [
    object({
      ...base,
      kind: enumeration(['RESISTANCE']),
      sets: number(1, 10),
      dose: object({
        unit: enumeration(['COUNT', 'SECONDS', 'METERS']),
        minimum: number(1, 3600, false),
        maximum: number(1, 3600, false),
        laterality: enumeration(['BILATERAL', 'PER_SIDE', 'ALTERNATING']),
      }),
      restSeconds: number(0, 600),
      load: nullable(
        object({
          kind: enumeration(['LOAD_KG', 'PERCENT_1RM']),
          value: number(0.001, 1000, false),
          basis: enumeration(['USER_REPORTED', 'OBSERVED', 'ADJUSTABLE_START']),
          referenceId: nullable(str),
        }),
      ),
    }),
    object({
      ...base,
      kind: enumeration(['TIMED']),
      seconds: number(1, 14400),
    }),
    object({
      ...base,
      kind: enumeration(['ENDURANCE']),
      mode: enumeration(['RUN', 'WALK', 'CYCLE']),
      seconds: number(1, 14400),
      distanceKm: nullable(number(0.001, 200, false)),
    }),
    object({
      ...base,
      kind: enumeration(['MOBILITY']),
      seconds: number(1, 3600),
    }),
  ],
};
const clock: Schema = {
  anyOf: [
    object({
      format: enumeration(['SEQUENTIAL']),
      allocationSeconds: nullable(number(1, 10800)),
    }),
    object({
      format: enumeration(['AMRAP']),
      capSeconds: number(1, 10800),
    }),
    object({
      format: enumeration(['FOR_TIME']),
      rounds: number(1, 50),
      capSeconds: number(1, 10800),
    }),
    object({
      format: enumeration(['ROUNDS']),
      rounds: number(1, 50),
      allocationSeconds: nullable(number(1, 10800)),
    }),
    object({ format: enumeration(['EMOM']), cycles: number(1, 120) }),
    object({
      format: enumeration(['INTERVAL']),
      rounds: number(1, 50),
      recoverySeconds: number(0, 3600),
    }),
  ],
};
export const WORKOUT_DRAFT_V14_SCHEMA: OpenAIJsonSchema = {
  name: 'workout_plan_draft_v14',
  schema: object({
    draftVersion: { type: 'integer', enum: [14] },
    modality: enumeration(Object.values(WORKOUT_MODALITY)),
    objective: enumeration([
      'WEIGHT_LOSS',
      'HYPERTROPHY',
      'STRENGTH',
      'CONDITIONING',
      'GENERAL_HEALTH',
      'MOBILITY',
      'ACTIVE_RECOVERY',
      'COMPLETE_DISTANCE',
    ]),
    title: str,
    sessions: array(
      object({
        weekday: enumeration([
          'MONDAY',
          'TUESDAY',
          'WEDNESDAY',
          'THURSDAY',
          'FRIDAY',
          'SATURDAY',
          'SUNDAY',
        ]),
        label: str,
        blocks: array(
          object({
            type: enumeration([
              'WARM_UP',
              'MOBILITY',
              'TECHNIQUE',
              'STRENGTH',
              'HYPERTROPHY',
              'SKILL',
              'GYMNASTICS',
              'WEIGHTLIFTING',
              'CONDITIONING',
              'INTERVAL',
              'ENDURANCE',
              'CORE',
              'COOLDOWN',
              'RECOVERY',
            ]),
            title: str,
            clock,
            activities: array(activities, 1, 20),
          }),
          1,
          12,
        ),
        progression,
      }),
      1,
      7,
    ),
    progression,
    adaptationRules: array(str, 1, 12),
  }),
};

/** Same closed schema is enforced locally; provider JSON validity is insufficient. */
export function draftSchemaIssue(
  value: unknown,
  schema: Schema = WORKOUT_DRAFT_V14_SCHEMA.schema,
  path = '$',
): string | null {
  if (Array.isArray(schema.anyOf)) {
    const branches = schema.anyOf as Schema[];
    if (
      branches.some((branch) => draftSchemaIssue(value, branch, path) === null)
    )
      return null;
    const record =
      value && typeof value === 'object' && !Array.isArray(value)
        ? (value as Readonly<Record<string, unknown>>)
        : null;
    const selected = branches.find((branch) => {
      if (branch.type === 'object' && record) {
        const properties = branch.properties as Readonly<
          Record<string, Schema>
        >;
        const key = properties.kind
          ? 'kind'
          : properties.format
            ? 'format'
            : null;
        return key
          ? Array.isArray(properties[key].enum) &&
              properties[key].enum.includes(record[key])
          : true;
      }
      return (
        branch.type === typeof value ||
        (branch.type === 'integer' && typeof value === 'number')
      );
    });
    return selected
      ? draftSchemaIssue(value, selected, path)
      : `${path}:UNION_MISMATCH`;
  }
  if (Array.isArray(schema.enum) && !schema.enum.includes(value))
    return `${path}:ENUM`;
  if (schema.type === 'null')
    return value === null ? null : `${path}:NULL_REQUIRED`;
  if (schema.type === 'object') {
    if (!value || typeof value !== 'object' || Array.isArray(value))
      return `${path}:OBJECT_REQUIRED`;
    const properties = schema.properties as Readonly<Record<string, Schema>>;
    if (Object.keys(value).some((key) => !(key in properties)))
      return `${path}:UNKNOWN_FIELD`;
    const record = value as Readonly<Record<string, unknown>>;
    for (const [key, child] of Object.entries(properties)) {
      const issue = draftSchemaIssue(record[key], child, `${path}.${key}`);
      if (issue) return issue;
    }
    return null;
  }
  if (schema.type === 'array') {
    if (
      !Array.isArray(value) ||
      value.length < Number(schema.minItems) ||
      value.length > Number(schema.maxItems)
    )
      return `${path}:ARRAY_BOUNDS`;
    for (let i = 0; i < value.length; i++) {
      const issue = draftSchemaIssue(
        value[i],
        schema.items as Schema,
        `${path}[${i}]`,
      );
      if (issue) return issue;
    }
    return null;
  }
  if (schema.type === 'string')
    return typeof value === 'string' &&
      value.length >= Number(schema.minLength ?? 0) &&
      value.length <= Number(schema.maxLength ?? Infinity)
      ? null
      : `${path}:STRING_REQUIRED`;
  if (schema.type === 'number' || schema.type === 'integer')
    return typeof value === 'number' &&
      Number.isFinite(value) &&
      (schema.type !== 'integer' || Number.isSafeInteger(value)) &&
      value >= Number(schema.minimum ?? -Infinity) &&
      value <= Number(schema.maximum ?? Infinity)
      ? null
      : `${path}:NUMBER_BOUNDS`;
  return `${path}:UNSUPPORTED_SCHEMA`;
}
