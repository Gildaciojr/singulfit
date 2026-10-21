import { AIJobStatus, FitnessGoal } from '@prisma/client';
import type { AIService } from '../../ai/ai.service';
import { GenerateWorkoutPlanV2InputBuilder } from './generate-workout-plan-v2-input.builder';
import {
  routingSnapshot,
  knownDatum,
  unknownDatum,
} from '../../conversation/tests/conversation-routing.fixtures';
import { WorkoutPlanningEngineV2Service } from './workout-planning-engine-v2.service';
import { WorkoutArtifactResolverService } from './workout-artifact-resolver.service';
import { WorkoutPlanningContextBuilder } from './workout-planning-context.builder';
import { WorkoutPlanningReadinessService } from './workout-planning-readiness.service';
import { WorkoutPlanningSafetyService } from './workout-planning-safety.service';
import { WorkoutPlanningStrategyService } from './workout-planning-strategy.service';
import { WorkoutPlanV2Validator } from './workout-plan-v2.validator';
import type { WorkoutPromptActivationService } from './workout-prompt-activation.service';
import { WORKOUT_PLANNING_V2_PROMPT } from './workout-planning-v2.prompt.definition';
import { weeklyProgramRepairAllowed } from './workout-weekly-program.compiler';
import replay from './workout-v15-saray-replay.fixtures.json';

type Activity = {
  kind: string;
  sets?: number;
  instruction?: string;
  dose?: { laterality: string };
};
type Block = {
  clock: { format: string; rounds?: number };
  activities: Activity[];
};
type Program = { slots: Record<string, { main: Block }> };

/** What a compliant repair looks like: one set per circuit round. */
function reducedProgram(text: string, rounds?: number): string {
  const program = JSON.parse(text) as Program;
  for (const slot of Object.values(program.slots)) {
    if (slot.main.clock.format !== 'ROUNDS') continue;
    if (rounds !== undefined) slot.main.clock.rounds = rounds;
    for (const a of slot.main.activities) {
      if (a.kind !== 'RESISTANCE') continue;
      a.sets = 1;
      // The repair also removes the reported home-support wording.
      a.instruction = (a.instruction ?? '').replace(
        /flexão de parede não usada;\s*/iu,
        '',
      );
      if (a.dose && /altern/iu.test(a.instruction ?? ''))
        a.dose.laterality = 'ALTERNATING';
    }
  }
  return JSON.stringify(program);
}

async function subject(outputs: readonly string[]) {
  const base = routingSnapshot();
  const snapshot = {
    ...base,
    training: {
      ...base.training,
      primaryGoal: knownDatum(FitnessGoal.WEIGHT_LOSS),
      preferredModality: knownDatum('HOME_WORKOUT'),
      environment: knownDatum('HOME'),
      experienceLevel: unknownDatum<string>(),
      weeklyFrequency: unknownDatum<number>(),
      sessionDurationMinutes: unknownDatum<number>(),
      availableEquipment: unknownDatum<readonly string[]>(),
    },
    routine: {
      ...base.routine,
      availableTrainingDays: knownDatum(['MONDAY', 'WEDNESDAY', 'FRIDAY']),
    },
    restrictions: { ...base.restrictions, physicalLimitations: knownDatum([]) },
  };
  const input = (
    await new GenerateWorkoutPlanV2InputBuilder({} as never, {} as never).build(
      {
        userId: 'saray-like',
        profileId: 'saray-like-profile',
        snapshot,
        currentMessage: 'Gere um treino para mim',
        requestId: 'a13f9b6f-replay',
        referenceDate: new Date('2026-10-19T21:00:10Z'),
      } as never,
    )
  ).generationInput;
  let calls = 0;
  const repairs: string[] = [];
  const response = (text: string) => ({
    outputText: text,
    responseId: `offline-${++calls}`,
    model: 'offline-replay',
    promptTokens: 1,
    completionTokens: 1,
    totalTokens: 2,
  });
  const runTextJob = jest.fn(
    (_id: string, options: Parameters<AIService['runTextJob']>[1]) => {
      const initial = response(outputs[0]);
      const repair = options?.repairInput?.(initial);
      if (repair) repairs.push(repair);
      const final = repair ? response(outputs[1] ?? outputs[0]) : initial;
      return Promise.resolve({
        ...final,
        providerCalls: repair ? 2 : 1,
        providerAttempts: repair ? [initial, final] : [initial],
      });
    },
  );
  const ai = {
    findWorkoutOperation: jest.fn().mockResolvedValue(null),
    createStandaloneJob: jest.fn().mockResolvedValue({
      id: 'job-replay',
      promptVersionId: 'p15',
      promptVersion: {
        name: String(WORKOUT_PLANNING_V2_PROMPT.name),
        version: Number(WORKOUT_PLANNING_V2_PROMPT.version),
        prompt: WORKOUT_PLANNING_V2_PROMPT.instructions,
      },
      status: AIJobStatus.PENDING,
      result: null,
      leaseExpiresAt: null,
    }),
    runTextJob,
    failJob: jest.fn().mockResolvedValue(undefined),
    completeJob: jest.fn().mockResolvedValue(undefined),
  } as unknown as AIService;
  const engine = new WorkoutPlanningEngineV2Service(
    new WorkoutArtifactResolverService(),
    new WorkoutPlanningReadinessService(),
    new WorkoutPlanningContextBuilder(),
    new WorkoutPlanningStrategyService(),
    new WorkoutPlanningSafetyService(),
    new WorkoutPlanV2Validator(),
    ai,
    undefined,
    {
      ensureActive: jest.fn().mockResolvedValue(undefined),
      isV15Authorized: () => true,
    } as unknown as WorkoutPromptActivationService,
  );
  return { engine, input, repairs, runTextJob };
}

describe('P0 Saray 19/10 replay: V15 circuit volume is repaired, never silently failed', () => {
  const original = replay.candidateOutput;

  it('reproduces the production rejection and now allows one reduction repair', async () => {
    const s = await subject([original, original]);
    await expect(s.engine.generateCandidate(s.input)).rejects.toThrow();
    expect(s.repairs).toHaveLength(1);
    expect(s.repairs[0]).toContain('sets count per round');
    // Sets inside ROUNDS are normalized to one per round before the volume
    // cap, so the phantom sets x rounds excess no longer reaches the repair.
    expect(s.repairs[0]).not.toContain('CONTEXTUAL_STRENGTH_VOLUME_EXCESSIVE');
    expect(s.repairs[0]).not.toContain('CIRCUIT_DOSE_IS_PER_ROUND');
    // Downstream correctable issues reach the same single repair.
    expect(s.repairs[0]).toContain('UNCONFIRMED_HOME_SUPPORT');
    expect(s.repairs[0]).toContain('TEXT_DOSE_LATERALITY_CONTRADICTION');
  });

  it('accepts a compliant reduced program on the single repair attempt', async () => {
    const s = await subject([original, reducedProgram(original)]);
    const result = await s.engine.generateCandidate(s.input);
    expect(s.repairs).toHaveLength(1);
    expect(s.runTextJob).toHaveBeenCalledTimes(1);
    expect(result.output.sessions).toHaveLength(3);
    expect(result.output.validation?.status ?? 'VALID').not.toBe('INVALID');
  });

  it('keeps other unsafe classes non-repairable', () => {
    const unsafe = (code: string) => ({
      code,
      path: 'session_1',
      reason: 'X',
      category: 'SAFETY',
      severity: 'ERROR',
    });
    for (const code of [
      'LIMITATION_CONFLICT',
      'INTENSITY_EXCESSIVE',
      'TECHNICAL_MOVEMENT_UNSAFE',
      'VOLUME_EXCESSIVE',
    ])
      expect(weeklyProgramRepairAllowed([unsafe(code)] as never)).toBe(false);
  });
  it('repairs a token one-round circuit instead of delivering it (production 19/10 22:19)', async () => {
    const underfilled = reducedProgram(original, 1);
    const s = await subject([underfilled, reducedProgram(original, 3)]);
    const result = await s.engine.generateCandidate(s.input);
    expect(s.repairs).toHaveLength(1);
    expect(s.repairs[0]).toContain('CIRCUIT_SINGLE_ROUND_UNDERFILLED');
    expect(s.repairs[0]).toContain('use 2-3 rounds');
    expect(result.output.sessions).toHaveLength(3);
  });

  // Battery 21/10 rerun: crossfit/home repairs saw CIRCUIT_DOSE_IS_PER_ROUND
  // and still kept sets > 1 inside ROUNDS. It is now normalized up front:
  // no provider repair is spent and one set per round is delivered.
  it('normalizes sets inside ROUNDS without spending the repair', async () => {
    const full = JSON.parse(reducedProgram(original, 3)) as Program;
    const slot = Object.values(full.slots).find(
      (s) => s.main.clock.format === 'ROUNDS',
    );
    const resistance = slot?.main.activities.find(
      (a) => a.kind === 'RESISTANCE',
    );
    if (!resistance) throw new Error('replay circuit missing');
    resistance.sets = 2;
    const s = await subject([
      JSON.stringify(full),
      reducedProgram(original, 3),
    ]);
    const result = await s.engine.generateCandidate(s.input);
    expect(s.repairs).toHaveLength(0);
    const circuitSets = result.output.sessions.flatMap((session) =>
      session.blocks
        .filter((b) => b.work?.format === 'ROUNDS')
        .flatMap((b) =>
          b.activities.flatMap((a) => (a.kind === 'STRENGTH' ? [a.sets] : [])),
        ),
    );
    expect(circuitSets.length).toBeGreaterThan(0);
    expect(circuitSets.every((n) => n === 1)).toBe(true);
  });

  it('accepts a full circuit without an extra provider call', async () => {
    const s = await subject([reducedProgram(original, 3)]);
    await s.engine.generateCandidate(s.input);
    expect(s.repairs).toHaveLength(0);
  });
});
