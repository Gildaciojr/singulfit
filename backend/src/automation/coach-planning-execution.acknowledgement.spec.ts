import { CONVERSATION_GOAL } from '../context/conversation-goal-planner.contract';
import { CoachPlanningExecutionService } from './coach-planning-execution.service';
import * as ack from './workout-generation-acknowledgement';

describe('acknowledges only a real workout generation (B2, 22/10)', () => {
  const runtime = {
    conversationId: 'conversation-id',
    messageId: 'request-id',
    correlationId: 'request-id',
    referenceDate: new Date('2026-10-22T19:00:00Z'),
  };
  function run(
    goal: string,
    options: { workout?: string | null; input?: boolean; canExecute?: boolean } = {},
  ) {
    const service = Object.create(
      CoachPlanningExecutionService.prototype,
    ) as CoachPlanningExecutionService;
    Object.defineProperty(service, 'prisma', { value: { $transaction: jest.fn() } });
    Object.defineProperty(service, 'logger', { value: { warn: jest.fn() } });
    return (
      service as unknown as {
        acknowledgeWorkoutGeneration: (...args: unknown[]) => Promise<void>;
      }
    ).acknowledgeWorkoutGeneration(
      'user-id',
      { workout: options.workout === undefined ? 'V2' : options.workout },
      {
        decision: { goal, canExecute: options.canExecute ?? true },
        workoutGenerationInput: options.input === false ? null : {},
        workoutProfileId: 'profile-id',
        workoutMutationReady: true,
      },
      runtime,
    );
  }
  afterEach(() => jest.restoreAllMocks());

  it.each([
    [CONVERSATION_GOAL.GENERATE_WORKOUT_PLAN, 'GENERATE'],
    [CONVERSATION_GOAL.UPDATE_WORKOUT_PLAN, 'UPDATE'],
  ])('acknowledges %s before generating', async (goal, effect) => {
    const spy = jest
      .spyOn(ack, 'scheduleWorkoutGenerationAck')
      .mockResolvedValue(true);
    await run(goal);
    expect(spy).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ messageId: 'request-id', effect }),
    );
  });

  it.each([
    ['a profile question', CONVERSATION_GOAL.ASK_PROFILE_INFORMATION, {}],
    ['a plan read', CONVERSATION_GOAL.SHOW_CURRENT_PLAN, {}],
    ['a non-V2 route', CONVERSATION_GOAL.GENERATE_WORKOUT_PLAN, { workout: null }],
    ['no generation input', CONVERSATION_GOAL.GENERATE_WORKOUT_PLAN, { input: false }],
    ['a blocked decision', CONVERSATION_GOAL.GENERATE_WORKOUT_PLAN, { canExecute: false }],
  ])('stays silent for %s', async (_name, goal, options) => {
    const spy = jest
      .spyOn(ack, 'scheduleWorkoutGenerationAck')
      .mockResolvedValue(true);
    await run(goal, options);
    expect(spy).not.toHaveBeenCalled();
  });

  it('never fails the generation when the acknowledgement cannot be scheduled', async () => {
    jest
      .spyOn(ack, 'scheduleWorkoutGenerationAck')
      .mockRejectedValue(new Error('db down'));
    await expect(run(CONVERSATION_GOAL.GENERATE_WORKOUT_PLAN)).resolves.toBeUndefined();
  });
});
