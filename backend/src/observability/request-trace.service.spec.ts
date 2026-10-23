import { NotFoundException } from '@nestjs/common';
import { RequestTraceService, traceReasonCode } from './request-trace.service';

const t0 = new Date('2026-10-23T12:00:00.000Z');
const later = (ms: number) => new Date(t0.getTime() + ms);

function subject(overrides: {
  message?: Record<string, unknown> | null;
  ingress?: Record<string, unknown> | null;
  events?: Record<string, unknown>[];
  jobs?: Record<string, unknown>[];
  outbound?: Record<string, unknown>[];
  scheduled?: Record<string, unknown>[];
}) {
  const prisma = {
    message: {
      findUnique: jest.fn().mockResolvedValue(
        overrides.message === undefined
          ? {
              id: 'req-1',
              direction: 'INBOUND',
              type: 'TEXT',
              content: 'gere um treino de academia, tenho dor no joelho',
              timestamp: t0,
              instanceName: 'singulfit',
              externalMessageId: 'wamid-1',
              conversationId: 'conv-1',
            }
          : overrides.message,
      ),
    },
    evolutionInboundEvent: {
      findUnique: jest.fn().mockResolvedValue(
        overrides.ingress === undefined
          ? { id: 'ing-1', turnProcessedAt: later(1000), createdAt: t0 }
          : overrides.ingress,
      ),
    },
    outboxEvent: { findMany: jest.fn().mockResolvedValue(overrides.events ?? []) },
    aIJob: { findMany: jest.fn().mockResolvedValue(overrides.jobs ?? []) },
    outboundMessage: { findMany: jest.fn().mockResolvedValue(overrides.outbound ?? []) },
    scheduledMessage: { findMany: jest.fn().mockResolvedValue(overrides.scheduled ?? []) },
  };
  return { prisma, service: new RequestTraceService(prisma as never) };
}

const processedEvent = {
  id: 'ev-1',
  eventType: 'WHATSAPP_MESSAGE_RECEIVED',
  status: 'PROCESSED',
  attempts: 1,
  availableAt: t0,
  processedAt: later(900),
  failedAt: null,
  lastError: null,
  createdAt: t0,
};
const job = (status: string, error: string | null = null) => ({
  id: 'job-1',
  type: 'WORKOUT_PLAN',
  status,
  attempts: 1,
  createdAt: t0,
  startedAt: later(1000),
  completedAt: status === 'COMPLETED' ? later(9000) : null,
  failedAt: status === 'FAILED' ? later(9000) : null,
  error,
  usage: [{ totalTokens: 1200, estimatedCost: '0.0042', model: 'gpt-x' }],
  workoutPlan: status === 'COMPLETED' ? { id: 'plan-1', createdAt: later(9100) } : null,
  dietPlan: null,
  nutritionPlanV2: null,
});
const scheduledReply = (status: string, sent: boolean) => ({
  id: 'sch-1',
  status,
  attempts: 1,
  scheduledFor: later(9200),
  sentAt: sent ? later(9500) : null,
  externalMessageId: sent ? 'wamid-out' : null,
  createdAt: later(9200),
  context: { source: 'WHATSAPP_COACH_COMMAND', sourceMessageId: 'req-1' },
  automationRule: { code: 'DAILY_COACH' },
});

describe('request trace (B4)', () => {
  it('follows a request to its plan and a delivery with provider evidence', async () => {
    const { service } = subject({
      events: [processedEvent],
      jobs: [job('COMPLETED')],
      scheduled: [scheduledReply('SENT', true)],
    });
    const trace = await service.trace('req-1');
    expect(trace).toMatchObject({
      outcome: 'SUCCEEDED',
      terminal: true,
      latencyMs: 9500,
      tokens: 1200,
      estimatedCostUsd: 0.0042,
    });
    expect(trace.stages.map((stage) => [stage.stage, stage.state])).toEqual([
      ['ORDERING', 'SUCCEEDED'],
      ['GENERATION', 'SUCCEEDED'],
      ['PERSISTENCE', 'SUCCEEDED'],
      ['DELIVERY', 'SUCCEEDED'],
    ]);
  });

  it('never exposes message text, plan content or free-text errors', async () => {
    const { service } = subject({
      events: [{ ...processedEvent, status: 'DEAD_LETTER', lastError: 'falhou para +5511999999999 com joelho' }],
      jobs: [job('FAILED', 'Validation failed: dor no joelho do cliente')],
    });
    const serialized = JSON.stringify(await service.trace('req-1'));
    expect(serialized).not.toMatch(/joelho|academia|5511999999999|Validation failed/u);
    expect(serialized).toContain('UNCLASSIFIED_ERROR');
  });

  it('a SENT row without provider evidence is not a delivery success', async () => {
    const { service } = subject({
      events: [processedEvent],
      scheduled: [{ ...scheduledReply('SENT', false) }],
    });
    const trace = await service.trace('req-1');
    expect(trace.outcome).toBe('PENDING');
    expect(trace.terminal).toBe(false);
    expect(trace.stages[3]).toMatchObject({ state: 'PENDING', reason: 'DELIVERY_UNCONFIRMED' });
  });

  it('distinguishes pending generation from terminal failure', async () => {
    const pending = await subject({ events: [processedEvent], jobs: [job('PROCESSING')] }).service.trace('req-1');
    expect(pending).toMatchObject({ outcome: 'PENDING', terminal: false });
    const failed = await subject({
      events: [processedEvent],
      jobs: [job('FAILED', 'DOSE_EXCEEDS_AUTHORED_BUDGET: cooldown 300s')],
    }).service.trace('req-1');
    expect(failed).toMatchObject({
      outcome: 'FAILED',
      terminal: true,
      outcomeReason: 'DOSE_EXCEEDS_AUTHORED_BUDGET',
    });
    expect(failed.stages[2]).toMatchObject({ reason: 'GENERATION_FAILED' });
  });

  it('a retryable FAILED event is pending; DEAD_LETTER is terminal', async () => {
    const retry = await subject({
      ingress: { id: 'ing-1', turnProcessedAt: null, createdAt: t0 },
      events: [{ ...processedEvent, status: 'FAILED', lastError: 'ORDERED_TURN_BLOCKED' }],
    }).service.trace('req-1');
    expect(retry).toMatchObject({ outcome: 'PENDING', terminal: false });
    const dead = await subject({
      ingress: { id: 'ing-1', turnProcessedAt: null, createdAt: t0 },
      events: [{ ...processedEvent, status: 'DEAD_LETTER', lastError: 'ORDERED_TURN_TERMINATED' }],
    }).service.trace('req-1');
    expect(dead).toMatchObject({ outcome: 'FAILED', outcomeReason: 'ORDERED_TURN_TERMINATED' });
  });

  it('flags a processed turn that never queued a reply (silent reply)', async () => {
    const trace = await subject({ events: [processedEvent] }).service.trace('req-1');
    expect(trace).toMatchObject({
      outcome: 'FAILED',
      terminal: true,
      outcomeReason: 'TURN_PROCESSED_WITHOUT_REPLY',
    });
  });

  it('reports a policy-canceled reply as canceled, not delivered', async () => {
    const trace = await subject({
      events: [processedEvent],
      scheduled: [scheduledReply('CANCELED', false)],
    }).service.trace('req-1');
    expect(trace).toMatchObject({ outcome: 'CANCELED', outcomeReason: 'DELIVERY_CANCELED_BY_POLICY' });
  });

  it('only traces inbound requests', async () => {
    await expect(
      subject({ message: null }).service.trace('missing'),
    ).rejects.toBeInstanceOf(NotFoundException);
    await expect(
      subject({
        message: { id: 'out', direction: 'OUTBOUND', type: 'TEXT', content: '', timestamp: t0, instanceName: 'x', externalMessageId: null, conversationId: 'c' },
      }).service.trace('out'),
    ).rejects.toBeInstanceOf(NotFoundException);
  });

  it.each([
    ['INTAKE_EVIDENCE_INVALID', 'INTAKE_EVIDENCE_INVALID'],
    ['DOSE_EXCEEDS_AUTHORED_BUDGET: 300s', 'DOSE_EXCEEDS_AUTHORED_BUDGET'],
    ['BadRequestException: algo', 'BAD_REQUEST_EXCEPTION'],
    ['o cliente disse que tem diabetes', 'UNCLASSIFIED_ERROR'],
    [null, null],
  ])('reason code of %j is %j', (error, code) => {
    expect(traceReasonCode(error)).toBe(code);
  });
});
