import type { WorkoutWeekday } from '@prisma/client';
import type { WorkoutModality } from './workout-planning-artifact.contract';
import type {
  WorkoutEquipment,
  WorkoutObjective,
} from './workout-planning-context.contract';
import type { WorkoutBlockType } from './workout-planning-strategy.contract';
import type {
  WorkoutActivityBase,
  WorkoutMetricPrescription,
  WorkoutPublicExerciseIdentity,
} from './workout-plan-v2.contract';

/** Generation-only wire contract. Never replaces a stored V2 document. */
export interface WorkoutProgressionV14 {
  readonly state: 'MAINTAIN' | 'PROGRESS' | 'REGRESS' | 'DELOAD' | 'REASSESS';
  readonly metric: 'SETS' | 'REPETITIONS' | 'WORK_SECONDS';
  readonly change: number;
  readonly condition: string;
}
interface DraftActivityBase {
  readonly name: string;
  readonly movementPattern: WorkoutActivityBase['movementPattern'];
  readonly publicIdentity: WorkoutPublicExerciseIdentity | null;
  readonly equipment: readonly WorkoutEquipment[];
  readonly instruction: string;
  readonly alerts: readonly string[];
  readonly intensity: 'LIGHT' | 'MODERATE' | 'HIGH';
  readonly effort: Readonly<{ kind: 'RPE' | 'RIR'; value: number }> | null;
  /** Attached scope: no model-authored keys or cross-references. */
  readonly progression: readonly WorkoutProgressionV14[];
}
export type WorkoutDoseV14 = Readonly<{
  unit: 'COUNT' | 'SECONDS' | 'METERS';
  minimum: number;
  maximum: number;
  laterality: 'BILATERAL' | 'PER_SIDE' | 'ALTERNATING';
}>;
export type WorkoutDraftActivityV14 = DraftActivityBase &
  (
    | Readonly<{
        kind: 'RESISTANCE';
        sets: number;
        dose: WorkoutDoseV14;
        restSeconds: number;
        load: WorkoutMetricPrescription | null;
      }>
    | Readonly<{ kind: 'TIMED'; seconds: number }>
    | Readonly<{
        kind: 'ENDURANCE';
        mode: 'RUN' | 'WALK' | 'CYCLE';
        seconds: number;
        distanceKm: number | null;
      }>
    | Readonly<{ kind: 'MOBILITY'; seconds: number }>
  );
export type WorkoutClockV14 =
  | Readonly<{ format: 'SEQUENTIAL'; allocationSeconds: number | null }>
  | Readonly<{ format: 'AMRAP'; capSeconds: number }>
  | Readonly<{ format: 'FOR_TIME'; rounds: number; capSeconds: number }>
  | Readonly<{
      format: 'ROUNDS';
      rounds: number;
      allocationSeconds: number | null;
    }>
  | Readonly<{ format: 'EMOM'; cycles: number }>
  | Readonly<{ format: 'INTERVAL'; rounds: number; recoverySeconds: number }>;
export interface WorkoutPlanDraftV14 {
  readonly draftVersion: 14;
  readonly modality: WorkoutModality;
  readonly objective: WorkoutObjective;
  readonly title: string;
  readonly sessions: readonly Readonly<{
    weekday: WorkoutWeekday;
    label: string;
    blocks: readonly Readonly<{
      type: WorkoutBlockType;
      title: string;
      clock: WorkoutClockV14;
      activities: readonly WorkoutDraftActivityV14[];
    }>[];
    progression: readonly WorkoutProgressionV14[];
  }>[];
  readonly progression: readonly WorkoutProgressionV14[];
  readonly adaptationRules: readonly string[];
}
