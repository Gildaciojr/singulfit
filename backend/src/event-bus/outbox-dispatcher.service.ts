import { Injectable, Logger } from '@nestjs/common';
import { OutboxEvent } from '@prisma/client';
import { EventHandlerRegistry } from './event-handler.registry';
import { OutboxService } from './outbox.service';
import { INTERNAL_EVENT } from './event-bus.constants';
import { DurableTextPendingError } from '../ai/durable-text-operation.contract';
import { DeliveryDeferredError, DeliveryPendingError } from './delivery-pending.error';

@Injectable()
export class OutboxDispatcherService {
  private readonly logger = new Logger(OutboxDispatcherService.name);

  constructor(
    private readonly outboxService: OutboxService,
    private readonly registry: EventHandlerRegistry,
  ) {}

  async drain(
    eventTypes?: readonly string[],
    at = new Date(),
  ): Promise<number> {
    const events = await this.outboxService.claimBatch(at, eventTypes);

    await Promise.allSettled(events.map((event) => this.process(event)));

    return events.length;
  }

  private async process(event: OutboxEvent): Promise<void> {
    const handler = this.registry.get(event.eventType);

    if (!handler) {
      await this.outboxService.markIgnored(event);
      return;
    }

    try {
      await handler(event);
      const completed = await this.outboxService.markProcessed(event);

      if (!completed) {
        this.logger.warn(`Lease perdido ao concluir evento ${event.id}`);
      }
    } catch (error: unknown) {
      if (error instanceof DeliveryDeferredError) {
        await this.outboxService.deferUntil(event, error.until);
        return;
      }
      if (error instanceof DeliveryPendingError) {
        // Bound polling; exhaustion retains operational dead-letter signaling
        // and audited manual retry instead of silently losing the input.
        if (Date.now() - event.createdAt.getTime() < 86_400_000) {
          await this.outboxService.deferDelivery(event);
          return;
        }
      }
      if (
        event.eventType === INTERNAL_EVENT.WORKOUT_ASYNC_COMPLETION &&
        error instanceof DurableTextPendingError
      ) {
        await this.outboxService.deferWorkoutCompletion(event);
        return;
      }
      const persisted = await this.outboxService.markFailed(event, error);

      if (!persisted) {
        this.logger.warn(`Lease perdido ao falhar evento ${event.id}`);
      }
    }
  }
}
