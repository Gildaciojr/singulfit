import { createHash } from 'node:crypto';
import { CoachPlanningExecutionService } from './coach-planning-execution.service';

// D3 (22/10): a request outside the deterministic reading is authorized by its
// durable model interpretation at entry; after a profile question, the resumed
// request must stay authorized by that same receipt. B3 (23/10): "pode preparar
// minha ficha?" is now read deterministically by the act frame, so the fixture
// uses a request with no plan noun the lexical path could recognize.
const original = {
  id: 'request-id',
  content: 'quero algo pra fazer na academia',
  timestamp: new Date('2026-10-22T19:00:00Z'),
};
const answer = {
  id: 'answer-id',
  content: 'academia',
  timestamp: new Date('2026-10-22T19:01:00Z'),
};

function subject(receiptEffect: 'GENERATE' | 'NONE' | null) {
  const service = Object.create(
    CoachPlanningExecutionService.prototype,
  ) as CoachPlanningExecutionService;
  const prisma = {
    message: {
      findFirst: jest.fn((query: { where: { id: string } }) =>
        Promise.resolve(
          query.where.id === original.id
            ? original
            : query.where.id === answer.id
              ? answer
              : null,
        ),
      ),
    },
    coachProfileAcquisitionCycle: {
      findFirst: jest.fn().mockResolvedValue({ id: 'cycle-id' }),
    },
    outboxEvent: {
      findUnique: jest.fn().mockResolvedValue(
        receiptEffect
          ? {
              payload: {
                state: 'COMPLETED',
                userId: 'user-id',
                conversationId: 'conversation-id',
                sourceMessageId: original.id,
                result: {
                  content: '',
                  evidence: {
                    workoutEffect: receiptEffect,
                    workoutRequestQuote: original.content,
                  },
                },
              },
            }
          : null,
      ),
    },
  };
  Object.defineProperty(service, 'prisma', { value: prisma });
  const authorize = () =>
    (
      service as unknown as {
        authorizeWorkoutEffect: (
          userId: string,
          runtime: Record<string, unknown>,
        ) => Promise<boolean>;
      }
    ).authorizeWorkoutEffect('user-id', {
      conversationId: 'conversation-id',
      messageId: answer.id,
      originalRequestMessageId: original.id,
      currentMessage: original.content,
      correlationId: answer.id,
      referenceDate: answer.timestamp,
    });
  return { authorize, prisma };
}

describe('semantic authorization survives the profile question (D3)', () => {
  it('resumes a request authorized only by its durable interpretation', async () => {
    const s = subject('GENERATE');
    await expect(s.authorize()).resolves.toBe(true);
    expect(s.prisma.coachProfileAcquisitionCycle.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          origin: { endsWith: `:${original.id}` },
          OR: expect.arrayContaining([
            {
              status: 'ANSWERED',
              resultCode: `ANSWERED:${createHash('sha256').update(answer.id).digest('hex')}`,
            },
          ]),
        }),
      }),
    );
  });

  it.each([
    ['without a receipt', null],
    ['when the model saw no workout effect', 'NONE' as const],
  ])('stays unauthorized %s', async (_name, effect) => {
    await expect(subject(effect).authorize()).resolves.toBe(false);
  });
});
