import {
  runningPlanningGate,
  type RunningPlanningGateInput,
} from './running-planning-gate.policy';

const gate = (input: Partial<RunningPlanningGateInput>) =>
  runningPlanningGate({
    declaredModality: null,
    profileModality: 'RUNNING',
    profileModalityExplicit: false,
    runningCapacityKm: null,
    ...input,
  });

describe('runningPlanningGate (B before A, then C)', () => {
  it('confirms a profile-only running that was never chosen explicitly first', () => {
    expect(gate({})).toEqual({
      runningModalityPrompt: 'CONFIRM_PROFILE_RUNNING',
    });
    // Even with a known capacity, the modality is confirmed before anything else.
    expect(gate({ runningCapacityKm: 3 })).toEqual({
      runningModalityPrompt: 'CONFIRM_PROFILE_RUNNING',
    });
  });

  it('does not confirm again once the user chose running explicitly', () => {
    expect(gate({ profileModalityExplicit: true })).toEqual({
      requiresRunningCapacityProfile: true,
    });
  });

  it('never confirms a modality declared in the request', () => {
    expect(gate({ declaredModality: 'RUNNING' })).toEqual({
      requiresRunningCapacityProfile: true,
    });
    expect(gate({ declaredModality: 'GYM_STRENGTH' })).toEqual({});
  });

  it('asks the capacity, then offers walking for 0 and allows running above 0', () => {
    const explicit = { profileModalityExplicit: true };
    expect(gate({ ...explicit, runningCapacityKm: null })).toEqual({
      requiresRunningCapacityProfile: true,
    });
    expect(gate({ ...explicit, runningCapacityKm: 0 })).toEqual({
      runningModalityPrompt: 'OFFER_WALKING',
    });
    expect(gate({ ...explicit, runningCapacityKm: 1.5 })).toEqual({});
  });

  it('offers walking for capacity 0 even when running was declared', () => {
    expect(gate({ declaredModality: 'RUNNING', runningCapacityKm: 0 })).toEqual(
      { runningModalityPrompt: 'OFFER_WALKING' },
    );
  });

  it.each(['GYM_STRENGTH', 'WALKING', 'HOME_WORKOUT', 'CROSSFIT'])(
    'confirms a saved %s modality when the request names none (owner rule 22/10)',
    (profileModality) => {
      expect(gate({ profileModality, runningCapacityKm: 0 })).toEqual({
        runningModalityPrompt: 'CONFIRM_PROFILE_MODALITY',
        profileModalityToConfirm: profileModality,
      });
    },
  );

  it.each(['GYM_STRENGTH', 'WALKING', 'HOME_WORKOUT', null])(
    'leaves a %s profile untouched once this request answered the question',
    (profileModality) => {
      expect(
        gate({
          profileModality,
          profileModalityExplicit: true,
          runningCapacityKm: 0,
        }),
      ).toEqual({});
    },
  );

  it('never confirms when there is no saved modality (the field itself is asked)', () => {
    expect(gate({ profileModality: null })).toEqual({});
  });

  it('never confirms a non-running modality declared in the request', () => {
    expect(
      gate({ profileModality: 'RUNNING', declaredModality: 'GYM_STRENGTH' }),
    ).toEqual({});
  });
});
