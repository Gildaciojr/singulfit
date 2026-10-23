import { Injectable } from '@nestjs/common';
import { workoutEquipmentBaseline } from './workout-equipment-defaults';
import { workoutExperienceNeedsModalityConfirmation } from './workout-experience-scope.policy';
import { RUNNING_COMPLETE_DISTANCE_REQUIRED_FIELDS } from '../../context/planning-profile-requirements.contract';
import type { CoachProfileSnapshot } from '../../context/coach-profile-snapshot.contract';
import {
  WORKOUT_ARTIFACT_TYPE,
  WORKOUT_MODALITY,
  type WorkoutArtifactType,
  type WorkoutModality,
  type WorkoutPlanningReadiness,
  type WorkoutReadinessField,
  type WorkoutSafetyFlag,
} from './workout-planning-artifact.contract';
import type {
  WorkoutPlanningValue,
  WorkoutRecognizedContext,
} from './workout-planning-context.contract';

@Injectable()
export class WorkoutPlanningReadinessService {
  evaluate(
    snapshot: CoachProfileSnapshot,
    artifactType: WorkoutArtifactType,
    modality: WorkoutModality,
    recognized: WorkoutRecognizedContext,
    previousPlanAvailable: boolean,
  ): WorkoutPlanningReadiness {
    const requiredFields = this.requiredFields(artifactType);
    if (
      modality === WORKOUT_MODALITY.CROSSFIT &&
      workoutExperienceNeedsModalityConfirmation(
        snapshot,
        recognized,
        modality,
      ) &&
      !requiredFields.includes('EXPERIENCE')
    )
      requiredFields.push('EXPERIENCE');
    const confirmationFields: readonly [
      WorkoutReadinessField,
      WorkoutPlanningValue<unknown> | undefined,
    ][] = [
      ['OBJECTIVE', recognized.objective],
      ['EXPERIENCE', recognized.experience],
      ['WEEKLY_FREQUENCY', recognized.weeklyFrequency],
      ['SESSION_DURATION', recognized.sessionDurationMinutes],
      ['ENVIRONMENT', recognized.environment],
      ['EQUIPMENT', recognized.equipment],
      ['PERCEIVED_CONDITIONING', recognized.perceivedConditioning],
    ];
    for (const [field, value] of confirmationFields)
      if (
        value?.status === 'REQUIRES_CONFIRMATION' &&
        !requiredFields.includes(field)
      )
        requiredFields.push(field);
    if (
      modality === WORKOUT_MODALITY.RUNNING &&
      recognized.objective?.status !== 'NOT_SET' &&
      recognized.objective?.value === 'COMPLETE_DISTANCE'
    ) {
      requiredFields.push(...RUNNING_COMPLETE_DISTANCE_REQUIRED_FIELDS);
    }
    // Any running plan needs a known current capacity (resolved modality,
    // including a profile fallback), never invented by the generator.
    if (
      modality === WORKOUT_MODALITY.RUNNING &&
      !requiredFields.includes('CURRENT_RUNNING_DISTANCE')
    )
      requiredFields.push('CURRENT_RUNNING_DISTANCE');
    const availableFields: WorkoutReadinessField[] = [];
    const missingFields: WorkoutReadinessField[] = [];
    const confirmationRequiredFields: WorkoutReadinessField[] = [];
    for (const field of requiredFields) {
      const state =
        field === 'EXPERIENCE' &&
        workoutExperienceNeedsModalityConfirmation(
          snapshot,
          recognized,
          modality,
        )
          ? 'MISSING'
          : this.fieldState(snapshot, recognized, field, previousPlanAvailable);
      if (state === 'AVAILABLE') availableFields.push(field);
      if (state === 'MISSING') missingFields.push(field);
      if (state === 'CONFIRMATION') confirmationRequiredFields.push(field);
    }
    if (
      modality === WORKOUT_MODALITY.CYCLING &&
      !this.availableEquipment(snapshot, recognized).includes('BIKE')
    ) {
      this.markMissing('EQUIPMENT', availableFields, missingFields);
    }
    // Capacity 0 ("ainda não corro") is known, but never enough to run.
    if (
      modality === WORKOUT_MODALITY.RUNNING &&
      (this.runningCapacityKm(snapshot, recognized) ?? 1) <= 0
    )
      this.markMissing(
        'CURRENT_RUNNING_DISTANCE',
        availableFields,
        missingFields,
      );

    const safetyFlags: WorkoutSafetyFlag[] = [
      ...(recognized.safetySignals ?? []),
    ];
    if (snapshot.conflicts.length > 0) safetyFlags.push('PROFILE_CONFLICT');
    if (
      snapshot.restrictions.physicalLimitations.status ===
        'REQUIRES_CONFIRMATION' ||
      (recognized.movementConstraints ?? []).some(
        (constraint) => constraint.status === 'REQUIRES_CONFIRMATION',
      )
    ) {
      safetyFlags.push('UNCONFIRMED_LIMITATION');
    }
    if (
      modality === WORKOUT_MODALITY.CROSSFIT &&
      (missingFields.includes('EXPERIENCE') ||
        this.fieldState(
          snapshot,
          recognized,
          'EXPERIENCE',
          previousPlanAvailable,
        ) !== 'AVAILABLE')
    ) {
      safetyFlags.push('TECHNICAL_MODALITY_WITHOUT_READINESS');
    }

    const blockingSafety = safetyFlags.some((flag) =>
      [
        'ACUTE_PAIN',
        'FEVER',
        'SIGNIFICANT_MALAISE',
        'REPORTED_INCAPACITY',
        'EXTREME_REQUEST',
        'REHABILITATION_REQUEST',
      ].includes(flag),
    );
    const status = blockingSafety
      ? 'BLOCKED'
      : missingFields.length > 0
        ? 'BLOCKED'
        : confirmationRequiredFields.length > 0 ||
            safetyFlags.includes('UNCONFIRMED_LIMITATION')
          ? 'REQUIRES_CONFIRMATION'
          : safetyFlags.length > 0
            ? 'READY_WITH_LIMITS'
            : 'READY';
    return Object.freeze({
      artifactType,
      modality,
      status,
      executionLevel:
        status === 'READY'
          ? 'FULL_PLAN'
          : status === 'READY_WITH_LIMITS'
            ? 'LIMITED_GUIDANCE'
            : status === 'REQUIRES_CONFIRMATION'
              ? 'CLARIFICATION_ONLY'
              : 'NO_EXECUTION',
      requiredFields: Object.freeze(requiredFields),
      availableFields: Object.freeze(availableFields),
      missingFields: Object.freeze(missingFields),
      confirmationRequiredFields: Object.freeze(confirmationRequiredFields),
      safetyFlags: Object.freeze([...new Set(safetyFlags)]),
    });
  }

  private requiredFields(
    artifact: WorkoutArtifactType,
  ): WorkoutReadinessField[] {
    if (artifact === WORKOUT_ARTIFACT_TYPE.POINT_GUIDANCE) {
      return ['MODALITY', 'PHYSICAL_LIMITATIONS'];
    }
    if (
      artifact === WORKOUT_ARTIFACT_TYPE.PLAN_REVIEW ||
      artifact === WORKOUT_ARTIFACT_TYPE.PLAN_ADAPTATION ||
      artifact === WORKOUT_ARTIFACT_TYPE.EXERCISE_SUBSTITUTION ||
      artifact === WORKOUT_ARTIFACT_TYPE.CURRENT_PLAN_PRESENTATION
    ) {
      return ['MODALITY', 'PHYSICAL_LIMITATIONS', 'CURRENT_PLAN'];
    }
    // Missing nonclinical preferences do not prevent a conservative AI plan.
    return ['MODALITY', 'PHYSICAL_LIMITATIONS'];
  }

  private fieldState(
    snapshot: CoachProfileSnapshot,
    recognized: WorkoutRecognizedContext,
    field: WorkoutReadinessField,
    previousPlanAvailable: boolean,
  ): 'AVAILABLE' | 'MISSING' | 'CONFIRMATION' {
    if (field === 'CURRENT_PLAN') {
      return previousPlanAvailable ? 'AVAILABLE' : 'MISSING';
    }
    if (field === 'PHYSICAL_LIMITATIONS') {
      const datum = snapshot.restrictions.physicalLimitations;
      if (!('value' in datum)) return 'MISSING';
      return datum.status === 'REQUIRES_CONFIRMATION'
        ? 'CONFIRMATION'
        : 'AVAILABLE';
    }
    const values: Readonly<
      Partial<Record<WorkoutReadinessField, WorkoutPlanningValue<unknown>>>
    > = {
      OBJECTIVE: recognized.objective,
      MODALITY: recognized.modality,
      EXPERIENCE: recognized.experience,
      WEEKLY_FREQUENCY: recognized.weeklyFrequency,
      SESSION_DURATION: recognized.sessionDurationMinutes,
      ENVIRONMENT: recognized.environment,
      EQUIPMENT: recognized.equipment,
      PERCEIVED_CONDITIONING: recognized.perceivedConditioning,
      TARGET_DISTANCE: recognized.targetDistanceKm,
      CURRENT_RUNNING_DISTANCE: recognized.currentRunningDistanceKm,
    };
    const datum = values[field];
    if (datum && datum.status !== 'NOT_SET') {
      return datum.status === 'REQUIRES_CONFIRMATION'
        ? 'CONFIRMATION'
        : 'AVAILABLE';
    }
    const snapshotDatum = this.snapshotDatum(snapshot, field);
    if (
      field === 'EQUIPMENT' &&
      (!snapshotDatum || snapshotDatum.status === 'UNKNOWN') &&
      workoutEquipmentBaseline(
        this.trainingEnvironment(snapshot, recognized) ?? undefined,
      )
    )
      return 'AVAILABLE';
    if (
      !snapshotDatum ||
      snapshotDatum.status === 'UNKNOWN' ||
      snapshotDatum.status === 'NOT_APPLICABLE'
    ) {
      return 'MISSING';
    }
    return snapshotDatum.status === 'REQUIRES_CONFIRMATION'
      ? 'CONFIRMATION'
      : 'AVAILABLE';
  }

  private snapshotDatum(
    snapshot: CoachProfileSnapshot,
    field: WorkoutReadinessField,
  ) {
    switch (field) {
      case 'OBJECTIVE':
        return snapshot.training.primaryGoal;
      case 'MODALITY':
        return snapshot.training.preferredModality;
      case 'EXPERIENCE':
        return snapshot.training.experienceLevel;
      case 'WEEKLY_FREQUENCY':
        return snapshot.training.weeklyFrequency;
      case 'SESSION_DURATION':
        return snapshot.training.sessionDurationMinutes;
      case 'ENVIRONMENT':
        return snapshot.training.environment;
      case 'EQUIPMENT':
        return snapshot.training.availableEquipment;
      case 'PERCEIVED_CONDITIONING':
        return snapshot.training.perceivedConditioning;
      case 'TARGET_DISTANCE':
        return snapshot.training.targetDistanceKm;
      case 'CURRENT_RUNNING_DISTANCE':
        return snapshot.training.currentRunningDistanceKm;
      default:
        return null;
    }
  }

  private runningCapacityKm(
    snapshot: CoachProfileSnapshot,
    recognized: WorkoutRecognizedContext,
  ): number | null {
    const declared = recognized.currentRunningDistanceKm;
    if (declared && declared.status !== 'NOT_SET') return declared.value;
    const stored = snapshot.training.currentRunningDistanceKm;
    return stored && 'value' in stored ? stored.value : null;
  }

  private availableEquipment(
    snapshot: CoachProfileSnapshot,
    recognized: WorkoutRecognizedContext,
  ): readonly string[] {
    if (recognized.equipment && recognized.equipment.status !== 'NOT_SET') {
      return recognized.equipment.value;
    }
    const datum = snapshot.training.availableEquipment;
    return 'value' in datum ? datum.value : Object.freeze([]);
  }

  private trainingEnvironment(
    snapshot: CoachProfileSnapshot,
    recognized: WorkoutRecognizedContext,
  ): string | null {
    if (recognized.environment && recognized.environment.status !== 'NOT_SET') {
      return recognized.environment.value;
    }
    const datum = snapshot.training.environment;
    return 'value' in datum ? datum.value : null;
  }

  private markMissing(
    field: WorkoutReadinessField,
    available: WorkoutReadinessField[],
    missing: WorkoutReadinessField[],
  ): void {
    const index = available.indexOf(field);
    if (index >= 0) available.splice(index, 1);
    if (!missing.includes(field)) missing.push(field);
  }
}
