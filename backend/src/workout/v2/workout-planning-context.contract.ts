import type {
  ActivityLevel,
  EnergyLevel,
  FitnessGoal,
  Gender,
} from '@prisma/client';
import type { CoachProfileSnapshot } from '../../context/coach-profile-snapshot.contract';
import type {
  WorkoutArtifactType,
  WorkoutModality,
  WorkoutSafetyFlag,
} from './workout-planning-artifact.contract';
import type { WorkoutPlanV2 } from './workout-plan-v2.contract';

export type WorkoutPlanningValue<T> =
  | Readonly<{
      status: 'CONFIRMED' | 'INFERRED' | 'REQUIRES_CONFIRMATION';
      value: T;
    }>
  | Readonly<{ status: 'NOT_SET' }>;

export type WorkoutExperienceLevel = 'BEGINNER' | 'INTERMEDIATE' | 'ADVANCED';
export type WorkoutEnvironment =
  | 'FULL_GYM'
  | 'LIMITED_GYM'
  | 'CROSSFIT_BOX'
  | 'HOME'
  | 'OUTDOOR'
  | 'STREET'
  | 'TRACK'
  | 'TRAIL'
  | 'ROAD'
  | 'INDOOR'
  | 'INDOOR_BIKE'
  | 'OUTDOOR_BIKE'
  | 'NO_EQUIPMENT';

export type WorkoutEquipment =
  | 'BARBELL'
  | 'DUMBBELL'
  | 'KETTLEBELL'
  | 'MACHINE'
  | 'CABLE'
  | 'BENCH'
  | 'PULL_UP_BAR'
  | 'RESISTANCE_BAND'
  | 'BODYWEIGHT'
  | 'BIKE'
  | 'TREADMILL'
  | 'ROW_ERGOMETER';

export type WorkoutObjective =
  | 'WEIGHT_LOSS'
  | 'HYPERTROPHY'
  | 'STRENGTH'
  | 'CONDITIONING'
  | 'GENERAL_HEALTH'
  | 'MOBILITY'
  | 'ACTIVE_RECOVERY'
  | 'COMPLETE_DISTANCE';

export type WorkoutMuscleFocus =
  | 'CHEST'
  | 'BACK'
  | 'SHOULDERS'
  | 'ARMS'
  | 'BICEPS'
  | 'TRICEPS'
  | 'CORE'
  | 'GLUTES'
  | 'QUADRICEPS'
  | 'HAMSTRINGS'
  | 'CALVES'
  | 'LOWER_BODY'
  | 'UPPER_BODY'
  | 'FULL_BODY';

export interface WorkoutMovementConstraint {
  readonly code:
    | 'KNEE_LOAD'
    | 'HIP_HINGE'
    | 'OVERHEAD'
    | 'IMPACT'
    | 'SPINAL_LOAD'
    | 'CUSTOM';
  readonly label: string;
  readonly status: 'CONFIRMED' | 'INFERRED' | 'REQUIRES_CONFIRMATION';
}

export type WorkoutFactSource =
  | 'CURRENT_EXPLICIT'
  | 'CONFIRMED_PROFILE'
  | 'HISTORY'
  | 'SAFE_INFERENCE'
  | 'CONSERVATIVE_DEFAULT';

export interface WorkoutMetricEvidence {
  readonly id: string;
  readonly kind:
    | import('./workout-plan-v2.contract').WorkoutMetricPrescription['kind']
    | 'ONE_REP_MAX_KG';
  readonly value: number;
  readonly source: 'USER_REPORTED' | 'OBSERVED';
}

export interface WorkoutRecognizedContext {
  readonly datedSessions?: readonly import('./dated-workout-sessions').DatedWorkoutSession[];
  /** Frozen on new owned requests; old durable inputs retain their experience semantics. */
  readonly experienceScopePolicy?: 'MODALITY_V1';
  /** Backend-owned evidence, never accepted from generated candidates. */
  readonly metricEvidence?: readonly WorkoutMetricEvidence[];
  readonly factSources?: Readonly<Partial<Record<string, WorkoutFactSource>>>;
  readonly runningTransitionPermission?: import('./workout-modality-resolution.service').RunningTransitionPermission;
  readonly modalityResolution?: import('./workout-modality-resolution.service').WorkoutModalityResolution;
  readonly runningTransitionAuthorized?: boolean;
  readonly previousPlanPolicy?: 'CONTEXT_ONLY' | 'REPLACE_FREELY';
  readonly artifactType?: WorkoutArtifactType;
  readonly modality?: WorkoutPlanningValue<WorkoutModality>;
  readonly objective?: WorkoutPlanningValue<WorkoutObjective>;
  readonly secondaryObjectives?: WorkoutPlanningValue<
    readonly WorkoutObjective[]
  >;
  readonly experience?: WorkoutPlanningValue<WorkoutExperienceLevel>;
  readonly weeklyFrequency?: WorkoutPlanningValue<number>;
  readonly sessionDurationMinutes?: WorkoutPlanningValue<number>;
  readonly availableTrainingDays?: WorkoutPlanningValue<readonly string[]>;
  readonly scheduledTrainingDays?: readonly string[];
  readonly environment?: WorkoutPlanningValue<WorkoutEnvironment>;
  readonly equipment?: WorkoutPlanningValue<readonly WorkoutEquipment[]>;
  readonly perceivedConditioning?: WorkoutPlanningValue<
    'LOW' | 'MODERATE' | 'HIGH'
  >;
  readonly intensityPreference?: WorkoutPlanningValue<
    'LIGHT' | 'MODERATE' | 'HIGH'
  >;
  readonly muscleFocus?: WorkoutPlanningValue<readonly WorkoutMuscleFocus[]>;
  readonly targetDistanceKm?: WorkoutPlanningValue<number>;
  readonly currentRunningDistanceKm?: WorkoutPlanningValue<number>;
  readonly targetEventDate?: WorkoutPlanningValue<string>;
  readonly movementConstraints?: readonly WorkoutMovementConstraint[];
  readonly safetySignals?: readonly WorkoutSafetyFlag[];
  readonly mutation?: Readonly<{
    readonly sourcePlanId?: string;
    readonly inheritedProfileFields?: readonly (keyof WorkoutRecognizedContext)[];
    readonly sourceCalendar?: readonly {
      readonly sessionSequence: number;
      readonly weekday: import('@prisma/client').WorkoutWeekday | null;
    }[];
    kind: 'PLAN_ADAPTATION' | 'EXERCISE_SUBSTITUTION';
    sourceActivityKey: string | null;
    sourceActivityName: string | null;
    reason:
      | 'DURATION'
      | 'FREQUENCY'
      | 'MUSCLE_FOCUS'
      | 'MODALITY'
      | 'EQUIPMENT'
      | 'LIMITATION'
      | 'PREFERENCE';
  }>;
  readonly purpose?:
    | 'CREATION'
    | 'REPLACEMENT'
    | 'ADAPTATION'
    | 'REVIEW'
    | 'REACTIVATION';
}

export interface WorkoutProgressEvidence {
  readonly energyLevel?: EnergyLevel;
  readonly feedback?: string;
  readonly source?: 'FITNESS_CHECK_IN';
  readonly observedAt: string;
  readonly adherenceScore: number | null;
  readonly perceivedEffort: number | null;
  readonly completedSessions: number | null;
  readonly expectedSessions: number | null;
}

export interface WorkoutPreviousPlanSummary {
  readonly strategy?: WorkoutPlanV2['strategy'];
  readonly sessionDetails?: WorkoutPlanV2['sessions'];
  readonly artifactType: WorkoutArtifactType;
  readonly modality: WorkoutModality;
  readonly objective: WorkoutObjective;
  readonly sessionCount: number;
  readonly sessionLabels: readonly string[];
  readonly validationStatus: WorkoutPlanV2['validation']['status'];
  readonly sessions: readonly Readonly<{
    sessionKey: string;
    sequence: number;
    label: string;
    activities: readonly Readonly<{
      activityKey: string;
      name: string;
      movementPattern: string;
      equipment: readonly WorkoutEquipment[];
    }>[];
  }>[];
}

export interface WorkoutPlanningContext {
  readonly datedSessions?: readonly import('./dated-workout-sessions').DatedWorkoutSession[];
  readonly metricEvidence?: readonly WorkoutMetricEvidence[];
  readonly resolvedFacts?: Readonly<
    Record<
      string,
      Readonly<{
        value: unknown;
        source: WorkoutFactSource;
        status: WorkoutPlanningValue<unknown>['status'];
        confidence: 'HIGH' | 'MEDIUM' | 'LOW';
      }>
    >
  >;
  readonly runningTransitionPermission?: import('./workout-modality-resolution.service').RunningTransitionPermission;
  readonly modalityResolution?: import('./workout-modality-resolution.service').WorkoutModalityResolution;
  readonly runningTransitionAuthorized?: boolean;
  readonly previousPlanPolicy?: 'CONTEXT_ONLY' | 'REPLACE_FREELY';
  readonly schemaVersion: 2;
  readonly artifactType: WorkoutArtifactType;
  readonly modality: WorkoutPlanningValue<WorkoutModality>;
  readonly referenceDate: string;
  readonly profile: {
    readonly fitnessGoal: WorkoutPlanningValue<FitnessGoal>;
    readonly activityLevel: WorkoutPlanningValue<ActivityLevel>;
    readonly ageYears: WorkoutPlanningValue<number>;
    readonly sex: WorkoutPlanningValue<Gender>;
  };
  readonly training: {
    readonly objective: WorkoutPlanningValue<WorkoutObjective>;
    readonly secondaryObjectives: WorkoutPlanningValue<
      readonly WorkoutObjective[]
    >;
    readonly experience: WorkoutPlanningValue<WorkoutExperienceLevel>;
    readonly weeklyFrequency: WorkoutPlanningValue<number>;
    readonly sessionDurationMinutes: WorkoutPlanningValue<number>;
    readonly environment: WorkoutPlanningValue<WorkoutEnvironment>;
    readonly equipment: WorkoutPlanningValue<readonly WorkoutEquipment[]>;
    readonly perceivedConditioning: WorkoutPlanningValue<
      'LOW' | 'MODERATE' | 'HIGH'
    >;
    readonly intensityPreference: WorkoutPlanningValue<
      'LIGHT' | 'MODERATE' | 'HIGH'
    >;
    readonly cardioAvailability: WorkoutPlanningValue<boolean>;
    readonly formatPreference: WorkoutPlanningValue<
      'INDIVIDUAL' | 'GROUP' | 'FLEXIBLE'
    >;
    readonly returningAfterBreak: WorkoutPlanningValue<boolean>;
    readonly availableTrainingDays: WorkoutPlanningValue<readonly string[]>;
    readonly scheduledTrainingDays?: WorkoutPlanningValue<readonly string[]>;
    readonly dailyTrainingWindows: WorkoutPlanningValue<readonly string[]>;
    readonly muscleFocus: WorkoutPlanningValue<readonly WorkoutMuscleFocus[]>;
    readonly targetDistanceKm: WorkoutPlanningValue<number>;
    readonly currentRunningDistanceKm: WorkoutPlanningValue<number>;
    readonly targetEventDate: WorkoutPlanningValue<string>;
  };
  readonly movementConstraints: readonly WorkoutMovementConstraint[];
  readonly safetySignals: readonly WorkoutSafetyFlag[];
  readonly progressEvidence: readonly WorkoutProgressEvidence[];
  readonly currentPlanAvailable: boolean;
  readonly previousPlan: WorkoutPreviousPlanSummary | null;
  readonly mutation: WorkoutRecognizedContext['mutation'] | null;
  readonly lifecyclePurpose: NonNullable<WorkoutRecognizedContext['purpose']>;
}

export interface WorkoutPlanningContextBuilderInput {
  readonly snapshot: CoachProfileSnapshot;
  readonly artifactType: WorkoutArtifactType;
  readonly modality: WorkoutModality;
  readonly recognizedContext: WorkoutRecognizedContext;
  readonly referenceDate: Date;
  readonly progressEvidence?: readonly WorkoutProgressEvidence[];
  readonly previousPlan?: WorkoutPlanV2;
}
