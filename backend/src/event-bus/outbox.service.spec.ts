import { ConfigService } from '@nestjs/config';
import { OutboxEvent, OutboxStatus } from '@prisma/client';
import { AuditService } from '../observability/audit.service';
import { EventService } from '../observability/event.service';
import { PrismaService } from '../prisma/prisma.service';
import { OutboxService } from './outbox.service';
import { INTERNAL_EVENT } from './event-bus.constants';

describe('OutboxService', () => {
  it('reconciles false onboarding completion in the worker even without further customer input and records recovery', async () => {
    const setup = createSubject();
    const recovered = {
      ...event(0),
      eventType: INTERNAL_EVENT.ACTIVATION_ONBOARDING_RESPONSE_REQUESTED,
      status: OutboxStatus.PENDING,
    };
    const query = jest
      .fn()
      .mockResolvedValueOnce([recovered])
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([]);
    Object.assign(setup.transaction, { $queryRaw: query });
    await expect(
      setup.service.claimBatch(new Date(), [recovered.eventType]),
    ).resolves.toEqual([]);
    expect(query).toHaveBeenCalledTimes(3);
    expect(setup.eventService.recordInTransaction).toHaveBeenCalledWith(
      setup.transaction,
      expect.objectContaining({
        eventType: 'EVENT_RECOVERED',
        severity: 'WARNING',
        metadata: expect.objectContaining({ reason: 'OUTBOUND_NOT_SENT' }),
      }),
    );
  });
  it('fences pending workout polling and preserves the existing failure retry budget', async () => {
    const subject = createSubject();
    const claimed = event(4);
    await expect(subject.service.deferWorkoutCompletion(claimed)).resolves.toBe(
      true,
    );
    expect(subject.prisma.outboxEvent.updateMany).toHaveBeenCalledWith({
      where: {
        id: claimed.id,
        status: OutboxStatus.PROCESSING,
        attempts: claimed.attempts,
        claimedAt: claimed.claimedAt,
      },
      data: {
        status: OutboxStatus.PENDING,
        availableAt: expect.any(Date),
        claimedAt: null,
        failedAt: null,
        lastError: null,
        attempts: { decrement: 1 },
      },
    });
    subject.prisma.outboxEvent.updateMany.mockResolvedValueOnce({ count: 0 });
    await expect(subject.service.deferWorkoutCompletion(claimed)).resolves.toBe(
      false,
    );
  });
  function event(attempts: number): OutboxEvent {
    const claimedAt = new Date('2026-06-10T15:00:00.000Z');

    return {
      id: 'outbox-id',
      eventType: 'MEDIA_RECEIVED',
      aggregateType: 'MEDIA_FILE',
      aggregateId: 'media-id',
      payload: {
        mediaFileId: 'media-id',
      },
      status: OutboxStatus.PROCESSING,
      attempts,
      availableAt: claimedAt,
      claimedAt,
      processedAt: null,
      failedAt: null,
      lastError: null,
      createdAt: claimedAt,
      updatedAt: claimedAt,
    };
  }

  function createSubject() {
    const transaction = {
      $executeRaw: jest.fn().mockResolvedValue(0),
      $queryRaw: jest.fn().mockResolvedValue([]),
      outboxEvent: {
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
        findUnique: jest.fn(),
        update: jest.fn(),
      },
    };
    const prisma = {
      $transaction: jest.fn(
        (operation: (client: typeof transaction) => unknown) =>
          operation(transaction),
      ),
      outboxEvent: {
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
        findMany: jest.fn(),
      },
    };
    const eventService = {
      recordInTransaction: jest.fn(),
    };
    const auditService = {
      recordInTransaction: jest.fn(),
    };
    const configService = {
      get: jest.fn((_key: string, fallback: string) => fallback),
    };
    const service = new OutboxService(
      prisma as unknown as PrismaService,
      configService as unknown as ConfigService,
      eventService as unknown as EventService,
      auditService as unknown as AuditService,
    );

    return {
      service,
      prisma,
      transaction,
      eventService,
      auditService,
    };
  }

  it('schedules exponential retry after a transient failure', async () => {
    const subject = createSubject();
    const claimed = event(2);

    await expect(
      subject.service.markFailed(claimed, new Error('provider offline')),
    ).resolves.toBe(true);
    expect(subject.transaction.outboxEvent.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          id: claimed.id,
          status: OutboxStatus.PROCESSING,
          claimedAt: claimed.claimedAt,
        },
        data: expect.objectContaining({
          status: OutboxStatus.FAILED,
          availableAt: expect.any(Date),
          lastError: 'provider offline',
        }),
      }),
    );
    expect(subject.eventService.recordInTransaction).toHaveBeenCalledWith(
      subject.transaction,
      expect.objectContaining({
        eventType: 'RETRY_SCHEDULED',
      }),
    );
  });

  it('moves an exhausted event to dead letter', async () => {
    const subject = createSubject();

    await subject.service.markFailed(event(10), new Error('permanent'));

    expect(subject.transaction.outboxEvent.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          status: OutboxStatus.DEAD_LETTER,
        }),
      }),
    );
    expect(subject.eventService.recordInTransaction).toHaveBeenCalledWith(
      subject.transaction,
      expect.objectContaining({
        eventType: 'DEAD_LETTER',
      }),
    );
  });

  it('closes a dead customer turn in the same transaction, audited, so later turns are released', async () => {
    const subject = createSubject();
    Object.assign(subject.transaction, {
      $executeRaw: jest.fn().mockResolvedValue(1),
      message: {
        findFirst: jest.fn().mockResolvedValue({
          conversationId: 'conversation-id',
          conversation: { userId: 'user-id', status: 'ACTIVE' },
        }),
      },
      scheduledMessage: {
        findFirst: jest.fn().mockResolvedValue(null),
        create: jest.fn().mockResolvedValue({ id: 'notice-id' }),
      },
      automationRule: {
        findUnique: jest
          .fn()
          .mockResolvedValue({ id: 'rule-id', enabled: true }),
      },
      userAutomationPreference: { upsert: jest.fn() },
    });
    Object.assign(subject.transaction.outboxEvent, { create: jest.fn() });
    const dead = {
      ...event(10),
      eventType: INTERNAL_EVENT.COACH_ONBOARDING_TEXT_RECEIVED,
      aggregateType: 'MESSAGE',
      aggregateId: 'message-id',
    };

    await subject.service.markFailed(dead, new Error('permanent'));

    expect(subject.eventService.recordInTransaction).toHaveBeenCalledWith(
      subject.transaction,
      expect.objectContaining({
        eventType: 'ORDERED_TURN_TERMINATED',
        metadata: expect.objectContaining({
          outboxEventId: dead.id,
          turnClosed: true,
          noticeScheduled: true,
        }),
      }),
    );
  });

  it('does not touch ordering for a dead event that is not a customer turn', async () => {
    const subject = createSubject();
    await subject.service.markFailed(event(10), new Error('permanent'));
    expect(subject.transaction.$executeRaw).not.toHaveBeenCalled();
    expect(subject.eventService.recordInTransaction).not.toHaveBeenCalledWith(
      subject.transaction,
      expect.objectContaining({ eventType: 'ORDERED_TURN_TERMINATED' }),
    );
  });

  it('recovers a dead-letter event through the administrative action', async () => {
    const subject = createSubject();
    const deadLetter = {
      ...event(10),
      status: OutboxStatus.DEAD_LETTER,
    };
    const recovered = {
      ...deadLetter,
      status: OutboxStatus.PENDING,
      attempts: 0,
    };
    subject.transaction.outboxEvent.findUnique.mockResolvedValue(deadLetter);
    subject.transaction.outboxEvent.update.mockResolvedValue(recovered);

    await expect(
      subject.service.retry(deadLetter.id, 'admin-id'),
    ).resolves.toBe(recovered);
    expect(subject.auditService.recordInTransaction).toHaveBeenCalledWith(
      subject.transaction,
      expect.objectContaining({
        userId: 'admin-id',
        action: 'OUTBOX_RETRIED',
      }),
    );
    expect(subject.eventService.recordInTransaction).toHaveBeenCalledWith(
      subject.transaction,
      expect.objectContaining({
        eventType: 'EVENT_RECOVERED',
      }),
    );
  });

  it.each([
    INTERNAL_EVENT.WHATSAPP_MESSAGE_RECEIVED,
    INTERNAL_EVENT.COACH_ONBOARDING_TEXT_RECEIVED,
  ])('does not reopen a terminal customer turn (%s)', async (eventType) => {
    const subject = createSubject();
    subject.transaction.outboxEvent.findUnique.mockResolvedValue({
      ...event(10),
      eventType,
      status: OutboxStatus.DEAD_LETTER,
    });
    await expect(
      subject.service.retry('outbox-id', 'admin-id'),
    ).rejects.toThrow('Turno encerrado');
    expect(subject.transaction.outboxEvent.update).not.toHaveBeenCalled();
    expect(subject.auditService.recordInTransaction).not.toHaveBeenCalled();
  });

  it('does not reopen a failed event whose customer turn already completed', async () => {
    const subject = createSubject();
    subject.transaction.outboxEvent.findUnique.mockResolvedValue({
      ...event(1),
      eventType: INTERNAL_EVENT.COACH_ONBOARDING_TEXT_RECEIVED,
      status: OutboxStatus.FAILED,
    });
    subject.transaction.$queryRaw.mockResolvedValue([{ id: 'closed-inbox' }]);
    await expect(
      subject.service.retry('outbox-id', 'admin-id'),
    ).rejects.toThrow('Turno encerrado');
    expect(subject.transaction.outboxEvent.update).not.toHaveBeenCalled();
  });
});
