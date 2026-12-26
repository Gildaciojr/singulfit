import { AIJobStatus, AIJobType, FitnessGoal, Prisma } from '@prisma/client';
import type { AIService } from '../../../ai/ai.service';
import type { AuditService } from '../../../observability/audit.service';
import type { WorkoutPlanV2 } from '../workout-plan-v2.contract';
import type {
  CompletedWorkoutPlanningGenerationResult,
  PendingWorkoutPlanningGenerationResult,
} from '../workout-planning-generation.contract';
import type { PersistWorkoutPlanV2Input } from './workout-plan-v2-persistence.contract';
import { WorkoutPlanV2PersistenceService } from './workout-plan-v2-persistence.service';
import { WorkoutPlanV2PersistenceValidator } from './workout-plan-v2-persistence.validator';
import { workoutDayEstimateColumns } from './prisma-workout-plan-v2.gateway';
import type {
  PersistedWorkoutPlanRecord,
  WorkoutPlanV2Repository,
} from './workout-plan-v2.repository';

const transaction = Object.freeze({
  marker: true,
}) as unknown as Prisma.TransactionClient;
const generatedAt = '2026-08-07T12:00:00.000Z';

function document(reused = false): WorkoutPlanV2 {
  return {
    schemaVersion: 2,
    artifactType: 'WEEKLY_PLAN',
    modality: 'HOME_WORKOUT',
    objective: 'GENERAL_HEALTH',
    lifecycleReason: 'CREATION',
    replacesPlanReference: null,
    title: 'Plano semanal V2',
    referenceDate: '2026-08-07',
    strategy: {
      schemaVersion: 2,
      artifactType: 'WEEKLY_PLAN',
      modality: 'HOME_WORKOUT',
      objective: { status: 'CONFIRMED', value: 'GENERAL_HEALTH' },
      secondaryObjectives: [],
      sessionFocuses: [],
      recoveryGuidance: 'Respeite o descanso entre as sessões.',
      muscleFocus: [],
      experience: { status: 'CONFIRMED', value: 'BEGINNER' },
      sessionCount: 1,
      sessionDurationMinutes: { status: 'CONFIRMED', value: 30 },
      environment: { status: 'CONFIRMED', value: 'HOME' },
      authorizedEquipment: ['BODYWEIGHT'],
      requiredBlocks: ['STRENGTH'],
      optionalBlocks: [],
      maximumActivitiesPerSession: 8,
      technicalMovementsAllowed: false,
      intensityPolicy: {
        scale: 'RPE',
        minimum: 4,
        maximum: 7,
        qualitativeLevel: 'MODERATE',
        exactLoadAllowed: false,
        exactPaceAllowed: false,
        exactPowerAllowed: false,
      },
      progressionPolicy: {
        initialState: 'MAINTAIN',
        maximumWeeklyIncreasePercent: 5,
        simultaneousVariablesAllowed: 1,
        requiresCompletedSessions: true,
        blocksOnSafetyFlag: true,
      },
      appliedConstraints: [],
      personalizationFactors: ['MODALITY'],
    },
    sessions: [
      {
        sessionKey: 'session-1',
        sequence: 1,
        label: 'Sessão 1',
        estimatedDurationMinutes: 30,
        blocks: [
          {
            blockKey: 'block-1',
            type: 'STRENGTH',
            title: 'Força',
            estimatedDurationMinutes: 20,
            activities: [
              {
                activityKey: 'activity-1',
                name: 'Agachamento livre',
                source: 'MODEL_GENERATED',
                movementPattern: 'SQUAT',
                equipment: ['BODYWEIGHT'],
                instruction: 'Execute com controle.',
                alerts: [],
                appliedConstraintCodes: [],
                kind: 'STRENGTH',
                sets: 3,
                repetitions: '10',
                restSeconds: 60,
                intensity: 'MODERATE',
              },
            ],
          },
        ],
      },
    ],
    progression: [],
    substitutions: [],
    adaptationRules: [],
    appliedConstraints: [],
    personalizationFactors: ['MODALITY'],
    safetyFlags: [],
    generationMetadata: {
      engineVersion: 2,
      promptVersionId: 'prompt-id',
      aiJobId: 'job-id',
      operationKey: 'operation-key',
      model: 'model-id',
      generatedAt,
      reused,
    },
    validation: { status: 'VALID', issues: [] },
  };
}

function pendingGeneration(): PendingWorkoutPlanningGenerationResult {
  const output = document(false);
  const storedResult = {
    candidateOutput: JSON.stringify({ title: output.title }),
    model: 'model-id',
  };
  const response = {
    responseId: 'response-id',
    model: 'model-id',
    outputText: storedResult.candidateOutput,
    promptTokens: 10,
    completionTokens: 20,
    totalTokens: 30,
  };
  return {
    status: 'PENDING_COMPLETION',
    output,
    aiJobId: 'job-id',
    operationKey: 'operation-key',
    storedResult,
    reused: false,
    completion: {
      userId: 'user-id',
      aiJobId: 'job-id',
      jobType: AIJobType.WORKOUT,
      response,
      result: storedResult,
    },
  };
}

function completedGeneration(): CompletedWorkoutPlanningGenerationResult {
  const output = document(true);
  return {
    status: 'ALREADY_COMPLETED',
    output,
    aiJobId: 'job-id',
    operationKey: 'operation-key',
    storedResult: {
      candidateOutput: JSON.stringify({ title: output.title }),
      model: 'model-id',
    },
    reused: true,
    completion: null,
  };
}

function persisted(): PersistedWorkoutPlanRecord {
  return {
    id: 'plan-id',
    userId: 'user-id',
    profileId: 'profile-id',
    aiJobId: 'job-id',
    title: 'Plano semanal V2',
    objective: FitnessGoal.MAINTENANCE,
    status: 'ACTIVE',
    generatedAt: new Date(generatedAt),
    createdAt: new Date(generatedAt),
    updatedAt: new Date(generatedAt),
    days: [
      {
        id: 'day-id',
        workoutPlanId: 'plan-id',
        dayNumber: 1,
        weekday: null,
        title: 'Sessão 1',
        ...workoutDayEstimateColumns(null),
        exercises: [
          {
            id: 'exercise-id',
            workoutDayId: 'day-id',
            exerciseName: 'Agachamento livre',
            sets: 3,
            reps: '10',
            restSeconds: 60,
            notes: JSON.stringify({
              schemaVersion: 2,
              sessionKey: 'session-1',
              blockKey: 'block-1',
              blockType: 'STRENGTH',
              blockTitle: 'Força',
              activity: document().sessions[0].blocks[0].activities[0],
            }),
          },
        ],
      },
    ],
  };
}

function input(
  generation:
    | PendingWorkoutPlanningGenerationResult
    | CompletedWorkoutPlanningGenerationResult = pendingGeneration(),
): PersistWorkoutPlanV2Input {
  return {
    generation,
    ownership: { userId: 'user-id', profileId: 'profile-id' },
    executionContext: { correlationId: 'correlation-id' },
  };
}

function setup(options?: {
  readonly status?: AIJobStatus;
  readonly existing?: PersistedWorkoutPlanRecord | null;
  readonly bodyWeightKg?: number | null;
}) {
  const order: string[] = [];
  const repository = {
    inTransaction: jest.fn(
      async <T>(
        operation: (client: Prisma.TransactionClient) => Promise<T>,
      ): Promise<T> => operation(transaction),
    ),
    acquireUserLock: jest.fn().mockResolvedValue(undefined),
    findOwnership: jest.fn().mockResolvedValue({
      profile: { goal: FitnessGoal.MAINTENANCE },
      aiJob: {
        id: 'job-id',
        userId: 'user-id',
        type: AIJobType.WORKOUT,
        status: options?.status ?? AIJobStatus.PROCESSING,
        promptVersionId: 'prompt-id',
        operationKey: 'operation-key',
      },
    }),
    findByAIJobId: jest.fn().mockResolvedValue(options?.existing ?? null),
    archiveActive: jest.fn().mockResolvedValue(undefined),
    create: jest.fn().mockImplementation(() => {
      order.push('persist');
      return Promise.resolve(persisted());
    }),
    ...(options?.bodyWeightKg !== undefined
      ? {
          findBodyWeightKg: jest.fn().mockResolvedValue(options.bodyWeightKg),
        }
      : {}),
  } as unknown as jest.Mocked<WorkoutPlanV2Repository>;
  const audit = {
    recordInTransaction: jest.fn().mockImplementation(() => {
      order.push('audit');
      return Promise.resolve({ id: 'audit-id' });
    }),
  } as unknown as jest.Mocked<AuditService>;
  const ai = {
    completeJobInTransaction: jest.fn().mockImplementation(() => {
      order.push('complete');
      return Promise.resolve({ id: 'usage-id' });
    }),
  } as unknown as jest.Mocked<AIService>;
  const service = new WorkoutPlanV2PersistenceService(
    repository,
    new WorkoutPlanV2PersistenceValidator(),
    audit,
    ai,
  );
  return { service, repository, audit, ai, order };
}

describe('WorkoutPlanV2PersistenceService', () => {
  describe('planned-session kcal estimate', () => {
    const createdDays = (test: ReturnType<typeof setup>) =>
      test.repository.create.mock.calls[0][1].days;

    it('stores an estimate per session from the owned body weight', async () => {
      const test = setup({ bodyWeightKg: 70 });
      await test.service.persist(input());

      expect(test.repository.findBodyWeightKg).toHaveBeenCalledWith(
        transaction,
        { userId: 'user-id', profileId: 'profile-id' },
      );
      const days = createdDays(test);
      expect(days.length).toBeGreaterThan(0);
      for (const day of days) {
        expect(day.estimate).toMatchObject({
          bodyWeightKg: 70,
          version: 'workout-kcal:v1',
        });
        expect(day.estimate!.kcalMax).toBeGreaterThanOrEqual(
          day.estimate!.kcalMin,
        );
      }
    });

    it.each([
      ['unknown body weight', { bodyWeightKg: null }],
      ['a repository without weight lookup', {}],
    ] as const)(
      'still persists the plan without an estimate for %s',
      async (_name, options) => {
        const test = setup(options);
        await expect(test.service.persist(input())).resolves.toMatchObject({
          persistence: 'CREATED',
        });
        for (const day of createdDays(test)) expect(day.estimate).toBeNull();
      },
    );
  });

  it('matches canonical exercise identities across UUID order without accepting changed or missing prescriptions', () => {
    const generation = pendingGeneration();
    const output = {
      ...generation.output,
      sessions: generation.output.sessions.map((session) => ({
        ...session,
        blocks: session.blocks.map((block) => ({
          ...block,
          activities: [
            ...block.activities,
            ...block.activities.map((activity) => ({
              ...activity,
              activityKey: `${activity.activityKey}-second`,
              name: 'Outro movimento sintético',
            })),
          ],
        })),
      })),
    };
    const request = input({ ...generation, output });
    const validator = new WorkoutPlanV2PersistenceValidator();
    const projection = validator.validateInput(request).projection;
    const base = persisted();
    const row = {
      ...base,
      title: projection.title,
      generatedAt: projection.generatedAt,
      days: projection.days.map((day) => ({
        ...base.days[0],
        ...day,
        exercises: day.exercises
          .map((exercise, index) => ({
            ...base.days[0].exercises[0],
            ...exercise,
            id: `uuid-${index}`,
          }))
          .reverse(),
      })),
    };
    const before = JSON.stringify(row);
    expect(() =>
      validator.assertIdempotentMatch(row, request, projection),
    ).not.toThrow();
    expect(JSON.stringify(row)).toBe(before);
    for (const exercises of [
      row.days[0].exercises.slice(1),
      row.days[0].exercises.map((exercise, index) =>
        index === 0 ? { ...exercise, reps: '999' } : exercise,
      ),
      row.days[0].exercises.map((exercise, index) =>
        index === 0 ? { ...exercise, notes: 'unrelated metadata' } : exercise,
      ),
    ])
      expect(() =>
        validator.assertIdempotentMatch(
          { ...row, days: [{ ...row.days[0], exercises }] },
          request,
          projection,
        ),
      ).toThrow();
  });
  it('projects two rows for a shared Saturday with distinct session numbers', async () => {
    const test = setup();
    const generation = pendingGeneration();
    const weekday = 'SATURDAY' as const;
    const datedSessions = (['GYM_STRENGTH', 'RUNNING'] as const).map(
      (modality) => ({ modality, weekday, date: '2026-12-26' }),
    );
    const output = {
      ...generation.output,
      strategy: {
        ...generation.output.strategy,
        datedSessions,
        sessionCount: 2,
      },
      sessions: datedSessions.map((slot, i) => ({
        ...generation.output.sessions[0],
        weekday,
        sessionKey: 'session-' + (i + 1),
        sequence: i + 1,
        label: slot.modality,
      })),
    };
    await test.service.persist(input({ ...generation, output }));
    expect(test.repository.create.mock.calls[0][1].days).toMatchObject([
      { dayNumber: 1, weekday },
      { dayNumber: 2, weekday },
    ]);
  });
  it('persists the AI weekday rather than slicing available days', async () => {
    const test = setup();
    const generation = pendingGeneration();
    const selected = {
      ...generation,
      output: {
        ...generation.output,
        sessions: generation.output.sessions.map((session) => ({
          ...session,
          weekday: 'THURSDAY' as const,
        })),
      },
    };
    await test.service.persist({
      ...input(selected),
      calendarWeekdays: [
        'MONDAY',
        'TUESDAY',
        'WEDNESDAY',
        'THURSDAY',
        'FRIDAY',
      ],
    });
    expect(test.repository.create.mock.calls[0][1].days[0].weekday).toBe(
      'THURSDAY',
    );
  });
  it('passes the complete execution result through the persistence transaction', async () => {
    const test = setup();
    const generation = pendingGeneration();
    const storedResult = {
      ...generation.storedResult,
      executionAudit: {
        providerCalls: 2,
        initialResponseId: 'resp_initial',
        repairResponseId: 'resp_repair',
      },
      durableTextOperation: {
        revision: 'workout-v9-background-v1',
        requestInput: 'frozen request',
        attempts: [
          { responseId: 'resp_initial' },
          { responseId: 'resp_repair' },
        ],
      },
      terminalMetadata: { revision: 'terminal-v1' },
    };
    await test.service.persist(input({ ...generation, storedResult }));
    expect(test.ai.completeJobInTransaction.mock.calls[0][0]).toBe(transaction);
    expect(test.ai.completeJobInTransaction.mock.calls[0][1].result).toEqual({
      ...storedResult,
      acceptedOutput: new WorkoutPlanV2PersistenceValidator().validateInput(
        input(generation),
      ).document,
    });
  });
  it.each(['MONDAY', null] as const)(
    'keeps the source calendar weekday %s during an exercise substitution',
    (weekday) => {
      const validated = new WorkoutPlanV2PersistenceValidator().validateInput({
        ...input(),
        calendarWeekdays: ['FRIDAY'],
        preservedCalendar: [{ sessionSequence: 1, weekday }],
      });
      expect(validated.projection.days[0].weekday).toBe(weekday);
    },
  );
  it.each([
    { id: 'newer-plan', userId: 'user-id', profileId: 'profile-id' },
    { id: 'source-plan', userId: 'other', profileId: 'profile-id' },
    null,
  ])(
    'rejects stale or foreign mutation sources under the user lock: %s',
    async (current) => {
      const test = setup();
      const findFirst = jest.fn().mockResolvedValue(current);
      test.repository.inTransaction.mockImplementation(async (operation) =>
        operation({
          workoutPlan: { findFirst },
        } as unknown as Prisma.TransactionClient),
      );
      await expect(
        test.service.persist({
          ...input(),
          expectedActivePlanId: 'source-plan',
        }),
      ).rejects.toThrow();
      expect(test.repository.acquireUserLock.mock.calls.length).toBeGreaterThan(
        0,
      );
      expect(findFirst).toHaveBeenCalled();
      expect(test.repository.archiveActive.mock.calls).toHaveLength(0);
      expect(test.repository.create.mock.calls).toHaveLength(0);
      expect(test.ai.completeJobInTransaction.mock.calls).toHaveLength(0);
    },
  );
  it('persists once and completes the AIJob after accepted persistence in one transaction', async () => {
    const test = setup();
    await expect(test.service.persist(input())).resolves.toMatchObject({
      persistence: 'CREATED',
      aiJobCompleted: true,
      aggregate: { id: 'plan-id', document: { schemaVersion: 2 } },
    });
    expect(test.repository.inTransaction.mock.calls).toHaveLength(1);
    expect(test.repository.archiveActive.mock.calls).toEqual([
      [transaction, 'user-id'],
    ]);
    expect(test.repository.create.mock.calls).toHaveLength(1);
    expect(test.order).toEqual(['persist', 'audit', 'complete']);
    expect(test.ai.completeJobInTransaction.mock.calls).toEqual([
      [
        transaction,
        expect.objectContaining({
          aiJobId: 'job-id',
          result: expect.objectContaining({
            candidateOutput: expect.any(String),
            model: 'model-id',
            acceptedOutput: expect.objectContaining({ schemaVersion: 2 }),
          }),
        }),
      ],
    ]);
  });

  it('maps session order to explicit weekdays without interpreting dayNumber as weekday', async () => {
    const test = setup();
    await test.service.persist({
      ...input(),
      calendarWeekdays: ['THURSDAY'],
    });

    expect(test.repository.create.mock.calls[0][1]).toEqual(
      expect.objectContaining({
        days: [expect.objectContaining({ dayNumber: 1, weekday: 'THURSDAY' })],
      }),
    );
  });

  it('does not complete the AIJob when canonical persistence fails', async () => {
    const test = setup();
    test.repository.create.mockRejectedValue(new Error('persistence failed'));
    await expect(test.service.persist(input())).rejects.toThrow(
      'persistence failed',
    );
    expect(test.ai.completeJobInTransaction.mock.calls).toHaveLength(0);
  });

  it('does not commit a partial plan when AIJob completion fails', async () => {
    const test = setup();
    let committed = false;
    test.repository.inTransaction.mockImplementation(
      async <T>(
        operation: (client: Prisma.TransactionClient) => Promise<T>,
      ): Promise<T> => {
        const result = await operation(transaction);
        committed = true;
        return result;
      },
    );
    test.ai.completeJobInTransaction.mockRejectedValue(
      new Error('completion failed'),
    );
    await expect(test.service.persist(input())).rejects.toThrow(
      'completion failed',
    );
    expect(test.repository.create.mock.calls).toHaveLength(1);
    expect(committed).toBe(false);
  });

  it('reuses a completed persisted plan without duplication or completion', async () => {
    const test = setup({
      status: AIJobStatus.COMPLETED,
      existing: persisted(),
    });
    await expect(
      test.service.persist(input(completedGeneration())),
    ).resolves.toMatchObject({ persistence: 'REUSED', aiJobCompleted: true });
    expect(test.repository.archiveActive.mock.calls).toHaveLength(0);
    expect(test.repository.create.mock.calls).toHaveLength(0);
    expect(test.audit.recordInTransaction.mock.calls).toHaveLength(0);
    expect(test.ai.completeJobInTransaction.mock.calls).toHaveLength(0);
  });

  it('rejects a persisted plan whose AIJob is still PROCESSING', async () => {
    const test = setup({ existing: persisted() });
    await expect(test.service.persist(input())).rejects.toThrow(
      'AIJob ainda não concluído',
    );
    expect(test.repository.create.mock.calls).toHaveLength(0);
    expect(test.ai.completeJobInTransaction.mock.calls).toHaveLength(0);
  });

  it('rejects a completed AIJob without its canonical plan', async () => {
    const test = setup({ status: AIJobStatus.COMPLETED });
    await expect(
      test.service.persist(input(completedGeneration())),
    ).rejects.toThrow('AIJob concluído sem plano');
    expect(test.repository.create.mock.calls).toHaveLength(0);
  });

  it('does not apply a conversational artifact as an active canonical plan', async () => {
    const test = setup();
    const generation = pendingGeneration();
    const invalid: PendingWorkoutPlanningGenerationResult = {
      ...generation,
      output: {
        ...generation.output,
        artifactType: 'POINT_GUIDANCE',
        strategy: {
          ...generation.output.strategy,
          artifactType: 'POINT_GUIDANCE',
        },
      },
    };
    await expect(test.service.persist(input(invalid))).rejects.toThrow(
      'não aplicável como plano canônico',
    );
    expect(test.repository.inTransaction.mock.calls).toHaveLength(0);
  });

  it('archives the old active plan and persists an exercise substitution as the new active V2 plan', async () => {
    const test = setup();
    const generation = pendingGeneration();
    const substitution: PendingWorkoutPlanningGenerationResult = {
      ...generation,
      output: {
        ...generation.output,
        artifactType: 'EXERCISE_SUBSTITUTION',
        lifecycleReason: 'ADAPTATION',
        strategy: {
          ...generation.output.strategy,
          artifactType: 'EXERCISE_SUBSTITUTION',
        },
      },
    };

    await expect(
      test.service.persist(input(substitution)),
    ).resolves.toMatchObject({
      persistence: 'CREATED',
      aggregate: {
        status: 'ACTIVE',
        document: { artifactType: 'EXERCISE_SUBSTITUTION' },
      },
    });
    expect(test.repository.archiveActive.mock.calls).toEqual([
      [transaction, 'user-id'],
    ]);
    expect(test.repository.create.mock.calls).toEqual([
      [
        transaction,
        expect.objectContaining({ userId: 'user-id', status: 'ACTIVE' }),
      ],
    ]);
  });
});
