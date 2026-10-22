import { OutboxEvent, OutboxStatus } from '@prisma/client';
import { EventHandlerRegistry } from './event-handler.registry';
import { OutboxDispatcherService } from './outbox-dispatcher.service';
import { OutboxService } from './outbox.service';
import { INTERNAL_EVENT } from './event-bus.constants';
import { DurableTextPendingError } from '../ai/durable-text-operation.contract';
import {
  DeliveryDeferredError,
  DeliveryPendingError,
} from './delivery-pending.error';

describe('OutboxDispatcherService', () => {
  it.each([
    INTERNAL_EVENT.ACTIVATION_ONBOARDING_RESPONSE_REQUESTED,
    INTERNAL_EVENT.COACH_ONBOARDING_TEXT_RECEIVED,
  ])(
    'does not mark a pending delivery/dependency PROCESSED or exhaust retries: %s',
    async (eventType) => {
      const claimed = { ...event(), eventType, createdAt: new Date() };
      const registry = new EventHandlerRegistry();
      registry.register(
        eventType,
        jest
          .fn()
          .mockRejectedValue(new DeliveryPendingError('pending-outbound')),
      );
      const outbox = {
        claimBatch: jest.fn().mockResolvedValue([claimed]),
        markProcessed: jest.fn(),
        markFailed: jest.fn(),
        deferDelivery: jest.fn().mockResolvedValue(true),
      };
      await new OutboxDispatcherService(
        outbox as unknown as OutboxService,
        registry,
      ).drain();
      expect(outbox.deferDelivery).toHaveBeenCalledWith(claimed);
      expect(outbox.markProcessed).not.toHaveBeenCalled();
      expect(outbox.markFailed).not.toHaveBeenCalled();
    },
  );
  it('signals exhausted dependency waiting through the existing failure/dead-letter path', async () => {
    const claimed = {
      ...event(),
      createdAt: new Date(Date.now() - 86_400_001),
    };
    const registry = new EventHandlerRegistry();
    const failure = new DeliveryPendingError('expired-dependency');
    registry.register(claimed.eventType, jest.fn().mockRejectedValue(failure));
    const outbox = {
      claimBatch: jest.fn().mockResolvedValue([claimed]),
      markProcessed: jest.fn(),
      markFailed: jest.fn().mockResolvedValue(true),
      deferDelivery: jest.fn(),
    };
    await new OutboxDispatcherService(
      outbox as unknown as OutboxService,
      registry,
    ).drain();
    expect(outbox.markFailed).toHaveBeenCalledWith(claimed, failure);
    expect(outbox.deferDelivery).not.toHaveBeenCalled();
  });
  it('fires a deliberately postponed event again at its new time (B2, 22/10)', async () => {
    const claimed = event();
    const until = new Date(Date.now() + 3_600_000);
    const registry = new EventHandlerRegistry();
    registry.register(
      claimed.eventType,
      jest
        .fn()
        .mockRejectedValue(new DeliveryDeferredError('scheduled-id', until)),
    );
    const outbox = {
      claimBatch: jest.fn().mockResolvedValue([claimed]),
      markProcessed: jest.fn(),
      markFailed: jest.fn(),
      deferUntil: jest.fn().mockResolvedValue(true),
    };
    await new OutboxDispatcherService(
      outbox as unknown as OutboxService,
      registry,
    ).drain();
    expect(outbox.deferUntil).toHaveBeenCalledWith(claimed, until);
    expect(outbox.markProcessed).not.toHaveBeenCalled();
    expect(outbox.markFailed).not.toHaveBeenCalled();
  });
  it('defers async workout polling without failure or consuming the failure retry budget', async () => {
    const claimed = {
      ...event(),
      eventType: INTERNAL_EVENT.WORKOUT_ASYNC_COMPLETION,
    };
    const registry = new EventHandlerRegistry();
    registry.register(
      claimed.eventType,
      jest.fn().mockRejectedValue(new DurableTextPendingError()),
    );
    const outbox = {
      claimBatch: jest.fn().mockResolvedValue([claimed]),
      markProcessed: jest.fn(),
      markFailed: jest.fn(),
      deferWorkoutCompletion: jest.fn().mockResolvedValue(true),
    };
    await new OutboxDispatcherService(
      outbox as unknown as OutboxService,
      registry,
    ).drain();
    expect(outbox.deferWorkoutCompletion).toHaveBeenCalledWith(claimed);
    expect(outbox.markFailed).not.toHaveBeenCalled();
    expect(outbox.markProcessed).not.toHaveBeenCalled();
  });
  function event(): OutboxEvent {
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
      attempts: 1,
      availableAt: claimedAt,
      claimedAt,
      processedAt: null,
      failedAt: null,
      lastError: null,
      createdAt: claimedAt,
      updatedAt: claimedAt,
    };
  }

  it('dispatches a claimed event and marks it processed', async () => {
    const claimed = event();
    const handler = jest.fn().mockResolvedValue(undefined);
    const registry = new EventHandlerRegistry();
    registry.register(claimed.eventType, handler);
    const outboxService = {
      claimBatch: jest.fn().mockResolvedValue([claimed]),
      markProcessed: jest.fn().mockResolvedValue(true),
      markFailed: jest.fn(),
      markIgnored: jest.fn(),
    };
    const dispatcher = new OutboxDispatcherService(
      outboxService as unknown as OutboxService,
      registry,
    );

    await expect(dispatcher.drain(['MEDIA_RECEIVED'])).resolves.toBe(1);
    expect(outboxService.claimBatch).toHaveBeenCalledWith(expect.any(Date), [
      'MEDIA_RECEIVED',
    ]);
    expect(handler).toHaveBeenCalledWith(claimed);
    expect(outboxService.markProcessed).toHaveBeenCalledWith(claimed);
    expect(outboxService.markFailed).not.toHaveBeenCalled();
  });

  it('keeps independent response events concurrent while their handlers await delivery', async () => {
    const registry = new EventHandlerRegistry();
    let release: (() => void) | undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const started: string[] = [];
    registry.register('AUTOMATION_TRIGGERED', async (event) => {
      started.push(event.id);
      await gate;
    });
    const events = [
      { ...event(), id: 'left-response', eventType: 'AUTOMATION_TRIGGERED' },
      { ...event(), id: 'right-response', eventType: 'AUTOMATION_TRIGGERED' },
    ];
    const outbox = {
      claimBatch: jest.fn().mockResolvedValue(events),
      markProcessed: jest.fn().mockResolvedValue(true),
      markFailed: jest.fn(),
      markIgnored: jest.fn(),
    };
    const pending = new OutboxDispatcherService(
      outbox as unknown as OutboxService,
      registry,
    ).drain();
    await Promise.resolve();
    expect(started).toEqual(['left-response', 'right-response']);
    expect(outbox.markProcessed).not.toHaveBeenCalled();
    release?.();
    await expect(pending).resolves.toBe(2);
    expect(outbox.markProcessed).toHaveBeenCalledTimes(2);
  });

  it('persists handler failure for retry', async () => {
    const claimed = event();
    const failure = new Error('handler failed');
    const registry = new EventHandlerRegistry();
    registry.register(claimed.eventType, jest.fn().mockRejectedValue(failure));
    const outboxService = {
      claimBatch: jest.fn().mockResolvedValue([claimed]),
      markProcessed: jest.fn(),
      markFailed: jest.fn().mockResolvedValue(true),
      markIgnored: jest.fn(),
    };
    const dispatcher = new OutboxDispatcherService(
      outboxService as unknown as OutboxService,
      registry,
    );

    await dispatcher.drain(['MEDIA_RECEIVED']);

    expect(outboxService.markFailed).toHaveBeenCalledWith(claimed, failure);
    expect(outboxService.markProcessed).not.toHaveBeenCalled();
  });
});
