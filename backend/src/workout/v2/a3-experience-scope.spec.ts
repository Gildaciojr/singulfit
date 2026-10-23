import {
  routingSnapshot,
  knownDatum,
} from '../../conversation/tests/conversation-routing.fixtures';
import { WorkoutPlanningContextBuilder } from './workout-planning-context.builder';
import { WorkoutPlanningReadinessService } from './workout-planning-readiness.service';
import { WorkoutPlanningStrategyService } from './workout-planning-strategy.service';
import type { WorkoutRecognizedContext } from './workout-planning-context.contract';

describe('A3 experience belongs to its declared modality', () => {
  const base = routingSnapshot();
  const snapshot = {
    ...base,
    training: {
      ...base.training,
      preferredModality: knownDatum('GYM_STRENGTH'),
      experienceLevel: knownDatum('ADVANCED'),
    },
  };
  function evaluate(recognized: WorkoutRecognizedContext) {
    recognized = { ...recognized, experienceScopePolicy: 'MODALITY_V1' };
    const context = new WorkoutPlanningContextBuilder().build({
      snapshot,
      artifactType: 'WEEKLY_PLAN',
      modality: 'CROSSFIT',
      recognizedContext: recognized,
      referenceDate: new Date('2026-10-23T12:00:00Z'),
    });
    return {
      context,
      strategy: new WorkoutPlanningStrategyService().build(context, 15),
      readiness: new WorkoutPlanningReadinessService().evaluate(
        snapshot,
        'WEEKLY_PLAN',
        'CROSSFIT',
        recognized,
        false,
      ),
    };
  }
  it('asks about CrossFit experience instead of inheriting advanced gym technique', () => {
    const result = evaluate({
      modality: { status: 'CONFIRMED', value: 'CROSSFIT' },
    });
    expect(result.context.training.experience.status).toBe('NOT_SET');
    expect(result.strategy.technicalMovementsAllowed).toBe(false);
    expect(result.readiness.missingFields).toContain('EXPERIENCE');
    expect(result.readiness.status).toBe('BLOCKED');
    expect(snapshot.training.experienceLevel).toEqual(knownDatum('ADVANCED'));
  });
  it('accepts an explicit level for the currently requested modality', () => {
    const result = evaluate({
      modality: { status: 'CONFIRMED', value: 'CROSSFIT' },
      experience: { status: 'CONFIRMED', value: 'INTERMEDIATE' },
      factSources: { experience: 'CURRENT_EXPLICIT' },
    });
    expect(result.strategy.technicalMovementsAllowed).toBe(true);
    expect(result.readiness.missingFields).not.toContain('EXPERIENCE');
  });
  it('does not disguise inherited profile experience as a new declaration', () => {
    const result = evaluate({
      modality: { status: 'CONFIRMED', value: 'CROSSFIT' },
      experience: { status: 'CONFIRMED', value: 'ADVANCED' },
      factSources: { experience: 'CONFIRMED_PROFILE' },
    });
    expect(result.strategy.technicalMovementsAllowed).toBe(false);
    expect(result.readiness.missingFields).toContain('EXPERIENCE');
  });
  it('retains the established context for historical inputs without the new policy', () => {
    const context = new WorkoutPlanningContextBuilder().build({
      snapshot,
      artifactType: 'WEEKLY_PLAN',
      modality: 'CROSSFIT',
      recognizedContext: {
        modality: { status: 'CONFIRMED', value: 'CROSSFIT' },
      },
      referenceDate: new Date('2026-10-23T12:00:00Z'),
    });
    expect(context.training.experience).toEqual({
      status: 'CONFIRMED',
      value: 'ADVANCED',
    });
  });
});
