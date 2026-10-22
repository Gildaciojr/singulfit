import {
  ConflictException,
  Injectable,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { OutboxEvent, OutboxStatus, Prisma, Severity } from '@prisma/client';
import { ConfigService } from '@nestjs/config';
import { AuditService } from '../observability/audit.service';
import { EventService } from '../observability/event.service';
import { PrismaService } from '../prisma/prisma.service';
import { ListOutboxEventsDto } from './dto/list-outbox-events.dto';
import {
  INTERNAL_EVENT,
  OUTBOX_SOURCE,
  OUTBOX_SYSTEM_EVENT,
} from './event-bus.constants';
import { terminateOrderedTurn } from './ordered-turn-termination';

export interface ClaimedOutboxEvent extends OutboxEvent {
  previousStatus: OutboxStatus;
  previousClaimedAt: Date | null;
}

@Injectable()
export class OutboxService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly configService: ConfigService,
    private readonly eventService: EventService,
    private readonly auditService: AuditService,
  ) {}

  async claimBatch(
    at = new Date(),
    eventTypes?: readonly string[],
  ): Promise<ClaimedOutboxEvent[]> {
    const leaseExpiredBefore = new Date(at.getTime() - this.getLeaseMs());
    const batchSize = this.getBatchSize();
    const maxAttempts = this.getMaxAttempts();
    const eventTypeFilter =
      eventTypes && eventTypes.length > 0
        ? Prisma.sql`AND "eventType" IN (${Prisma.join(eventTypes)})`
        : Prisma.empty;

    return this.prisma.$transaction(async (transaction) => {
      if (
        !eventTypes?.length ||
        eventTypes.includes(INTERNAL_EVENT.WHATSAPP_MESSAGE_RECEIVED)
      ) {
        // Old consumers could acknowledge an admission without materializing a
        // coach event. Reopen its original parent, preserving the retry budget.
        // A terminal retry still requires the existing audited admin action.
        const orphans = await transaction.$queryRaw<OutboxEvent[]>`
          WITH candidates AS (
            SELECT event."id" FROM "outbox_events" event
            JOIN "evolution_inbound_events" inbox ON inbox."id" = event."aggregateId"
            WHERE event."eventType" = ${INTERNAL_EVENT.WHATSAPP_MESSAGE_RECEIVED}
              AND event."status" = 'PROCESSED'::"OutboxStatus"
              AND inbox."admissionSequence" IS NOT NULL AND inbox."turnProcessedAt" IS NULL
              AND NOT EXISTS (
                SELECT 1 FROM "messages" message
                JOIN "conversations" conversation ON conversation."id" = message."conversationId"
                JOIN "outbox_events" coach ON coach."aggregateId" = message."id"
                WHERE message."instanceName" = inbox."instanceName"
                  AND message."externalMessageId" = inbox."externalMessageId"
                  AND conversation."userId" = inbox."orderingUserId"
                  AND coach."eventType" = ${INTERNAL_EVENT.COACH_ONBOARDING_TEXT_RECEIVED}
              )
            ORDER BY event."createdAt", event."id"
            FOR UPDATE OF event SKIP LOCKED LIMIT ${batchSize}
          )
          UPDATE "outbox_events" event SET "status" = 'FAILED'::"OutboxStatus",
            "availableAt" = (${at}::timestamptz AT TIME ZONE 'UTC'),
            "claimedAt" = NULL, "processedAt" = NULL,
            "failedAt" = (${at}::timestamptz AT TIME ZONE 'UTC'),
            "lastError" = 'ORDERED_INGRESS_MISSING_CONSUMER',
            "updatedAt" = (${at}::timestamptz AT TIME ZONE 'UTC')
          FROM candidates WHERE event."id" = candidates."id" RETURNING event.*
        `;
        for (const event of orphans) {
          await this.eventService.recordInTransaction(transaction, {
            source: OUTBOX_SOURCE,
            severity: Severity.WARNING,
            eventType: OUTBOX_SYSTEM_EVENT.EVENT_RECOVERED,
            message: 'Posição sequenciada sem consumidor recuperada',
            metadata: this.eventMetadata(event, {
              reason: 'ORDERED_INGRESS_MISSING_CONSUMER',
            }),
          });
        }
      }
      if (
        !eventTypes?.length ||
        eventTypes.includes(
          INTERNAL_EVENT.ACTIVATION_ONBOARDING_RESPONSE_REQUESTED,
        )
      ) {
        // Reconcile false completion from the previous consumer even if the
        // customer never sends another message. SENT remains sender-idempotent.
        const recovered = await transaction.$queryRaw<OutboxEvent[]>`
          WITH candidates AS (
            SELECT event."id"
            FROM "outbox_events" AS event
            JOIN "outbound_messages" AS outbound
              ON outbound."id" = event."payload"->>'outboundMessageId'
            WHERE event."eventType" = ${INTERNAL_EVENT.ACTIVATION_ONBOARDING_RESPONSE_REQUESTED}
              AND event."status" = 'PROCESSED'::"OutboxStatus"
              AND outbound."status" IN ('PENDING'::"OutboundMessageStatus", 'SENDING'::"OutboundMessageStatus", 'FAILED'::"OutboundMessageStatus")
            ORDER BY event."createdAt", event."id"
            FOR UPDATE OF event SKIP LOCKED
            LIMIT ${batchSize}
          )
          UPDATE "outbox_events" AS event
          SET "status" = 'PENDING'::"OutboxStatus", "attempts" = 0,
            "availableAt" = (${at}::timestamptz AT TIME ZONE 'UTC'), "claimedAt" = NULL, "processedAt" = NULL,
            "failedAt" = NULL, "lastError" = NULL, "updatedAt" = (${at}::timestamptz AT TIME ZONE 'UTC')
          FROM candidates WHERE event."id" = candidates."id"
          RETURNING event.*
        `;
        for (const event of recovered) {
          await this.eventService.recordInTransaction(transaction, {
            source: OUTBOX_SOURCE,
            severity: Severity.WARNING,
            eventType: OUTBOX_SYSTEM_EVENT.EVENT_RECOVERED,
            message:
              'Conclusão de onboarding sem confirmação de envio recuperada',
            metadata: this.eventMetadata(event, {
              reason: 'OUTBOUND_NOT_SENT',
            }),
          });
        }
      }
      const exhausted = await transaction.$queryRaw<OutboxEvent[]>`
        WITH candidates AS (
          SELECT "id"
          FROM "outbox_events"
          WHERE
            "attempts" >= ${maxAttempts}
            ${eventTypeFilter}
            AND (
              (
                "status" IN (
                  'PENDING'::"OutboxStatus",
                  'FAILED'::"OutboxStatus"
                )
                AND "availableAt" <= (${at}::timestamptz AT TIME ZONE 'UTC')
              )
              OR (
                "status" = 'PROCESSING'::"OutboxStatus"
                AND "claimedAt" <= (${leaseExpiredBefore}::timestamptz AT TIME ZONE 'UTC')
              )
            )
          ORDER BY "availableAt" ASC, "createdAt" ASC, "id" ASC
          FOR UPDATE SKIP LOCKED
          LIMIT ${batchSize}
        )
        UPDATE "outbox_events" AS event
        SET
          "status" = 'DEAD_LETTER'::"OutboxStatus",
          "claimedAt" = NULL,
          "failedAt" = (${at}::timestamptz AT TIME ZONE 'UTC'),
          "lastError" = COALESCE(
            event."lastError",
            'Lease expirado após esgotar as tentativas'
          ),
          "updatedAt" = (${at}::timestamptz AT TIME ZONE 'UTC')
        FROM candidates
        WHERE event."id" = candidates."id"
        RETURNING event.*
      `;

      for (const event of exhausted) {
        await this.eventService.recordInTransaction(transaction, {
          source: OUTBOX_SOURCE,
          severity: Severity.CRITICAL,
          eventType: OUTBOX_SYSTEM_EVENT.DEAD_LETTER,
          message: 'Evento com lease expirado movido para dead letter',
          metadata: this.eventMetadata(event),
        });
        await this.terminateDeadTurn(transaction, event, at);
      }

      const events = await transaction.$queryRaw<ClaimedOutboxEvent[]>`
        WITH candidates AS (
          SELECT
            "id",
            "status",
            "claimedAt"
          FROM "outbox_events"
          WHERE
            "attempts" < ${maxAttempts}
            ${eventTypeFilter}
            AND (
              (
                "status" IN (
                  'PENDING'::"OutboxStatus",
                  'FAILED'::"OutboxStatus"
                )
                AND "availableAt" <= (${at}::timestamptz AT TIME ZONE 'UTC')
              )
              OR (
                "status" = 'PROCESSING'::"OutboxStatus"
                AND "claimedAt" <= (${leaseExpiredBefore}::timestamptz AT TIME ZONE 'UTC')
              )
            )
          ORDER BY "availableAt" ASC, "createdAt" ASC, "id" ASC
          FOR UPDATE SKIP LOCKED
          LIMIT ${batchSize}
        ),
        claimed AS (
          UPDATE "outbox_events" AS event
          SET
            "status" = 'PROCESSING'::"OutboxStatus",
            "attempts" = event."attempts" + 1,
            "claimedAt" = (${at}::timestamptz AT TIME ZONE 'UTC'),
            "failedAt" = NULL,
            "lastError" = NULL,
            "updatedAt" = (${at}::timestamptz AT TIME ZONE 'UTC')
          FROM candidates
          WHERE event."id" = candidates."id"
          RETURNING event.*
        )
        SELECT
          claimed.*,
          candidates."status" AS "previousStatus",
          candidates."claimedAt" AS "previousClaimedAt"
        FROM claimed
        JOIN candidates ON candidates."id" = claimed."id"
      `;

      for (const event of events) {
        if (event.previousStatus === OutboxStatus.PROCESSING) {
          await this.eventService.recordInTransaction(transaction, {
            source: OUTBOX_SOURCE,
            severity: Severity.WARNING,
            eventType: OUTBOX_SYSTEM_EVENT.LEASE_EXPIRED,
            message: 'Evento recuperado após expiração do lease',
            metadata: this.eventMetadata(event, {
              previousClaimedAt: event.previousClaimedAt?.toISOString() ?? null,
            }),
          });
        }

        if (event.previousStatus === OutboxStatus.FAILED) {
          await this.eventService.recordInTransaction(transaction, {
            source: OUTBOX_SOURCE,
            severity: Severity.INFO,
            eventType: OUTBOX_SYSTEM_EVENT.RETRY_EXECUTED,
            message: 'Retry de evento iniciado',
            metadata: this.eventMetadata(event),
          });
        }
      }

      return events;
    });
  }

  async markProcessed(event: OutboxEvent): Promise<boolean> {
    if (event.eventType === INTERNAL_EVENT.COACH_ONBOARDING_TEXT_RECEIVED) {
      return this.prisma.$transaction(async (transaction) => {
        const completed = await transaction.outboxEvent.updateMany({
          where: this.claimFence(event),
          data: {
            status: OutboxStatus.PROCESSED,
            processedAt: new Date(),
            claimedAt: null,
            failedAt: null,
            lastError: null,
          },
        });
        if (completed.count !== 1) return false;
        // This also releases a turn handled outside initial onboarding (access
        // rejection, read-only command, completed profile). Never releases a stale lease.
        await transaction.$executeRaw`
          UPDATE "evolution_inbound_events" inbox
          SET "turnProcessedAt" = (${new Date()}::timestamptz AT TIME ZONE 'UTC')
          FROM "messages" message, "conversations" conversation
          WHERE message."id" = ${event.aggregateId}
            AND conversation."id" = message."conversationId"
            AND conversation."userId" = inbox."orderingUserId"
            AND inbox."instanceName" = message."instanceName"
            AND inbox."externalMessageId" = message."externalMessageId"
            AND inbox."admissionSequence" IS NOT NULL AND inbox."turnProcessedAt" IS NULL
        `;
        return true;
      });
    }
    const result = await this.prisma.outboxEvent.updateMany({
      where: this.claimFence(event),
      data: {
        status: OutboxStatus.PROCESSED,
        processedAt: new Date(),
        claimedAt: null,
        failedAt: null,
        lastError: null,
      },
    });

    return result.count === 1;
  }

  async deferWorkoutCompletion(event: OutboxEvent): Promise<boolean> {
    const interval = this.integerConfig(
      'AI_RECOVERY_INTERVAL_MS',
      30_000,
      1_000,
      3_600_000,
    );
    return this.deferPending(event, interval);
  }

  async deferDelivery(event: OutboxEvent): Promise<boolean> {
    return this.deferPending(event, 30_000);
  }

  /** The consumer postponed the effect: fire the same event again at `until`. */
  async deferUntil(event: OutboxEvent, until: Date): Promise<boolean> {
    return this.deferPending(event, Math.max(0, until.getTime() - Date.now()));
  }

  private async deferPending(
    event: OutboxEvent,
    interval: number,
  ): Promise<boolean> {
    const result = await this.prisma.outboxEvent.updateMany({
      where: { ...this.claimFence(event), attempts: event.attempts },
      data: {
        status: OutboxStatus.PENDING,
        availableAt: new Date(Date.now() + interval),
        claimedAt: null,
        failedAt: null,
        lastError: null,
        // Waiting for an existing provider response is not a failed attempt.
        attempts: { decrement: 1 },
      },
    });
    return result.count === 1;
  }

  async markIgnored(event: OutboxEvent): Promise<boolean> {
    return this.prisma.$transaction(async (transaction) => {
      const result = await transaction.outboxEvent.updateMany({
        where: this.claimFence(event),
        data: {
          status: OutboxStatus.PROCESSED,
          processedAt: new Date(),
          claimedAt: null,
          failedAt: null,
          lastError: null,
        },
      });

      if (result.count === 1) {
        await this.eventService.recordInTransaction(transaction, {
          source: OUTBOX_SOURCE,
          severity: Severity.INFO,
          eventType: OUTBOX_SYSTEM_EVENT.EVENT_IGNORED,
          message: 'Evento sem consumidor registrado foi ignorado',
          metadata: this.eventMetadata(event),
        });
      }

      return result.count === 1;
    });
  }

  async markFailed(event: OutboxEvent, error: unknown): Promise<boolean> {
    const failedAt = new Date();
    const lastError = this.safeError(error);
    const deadLetter = event.attempts >= this.getMaxAttempts();
    const nextAvailableAt = deadLetter
      ? event.availableAt
      : new Date(failedAt.getTime() + this.retryDelayMs(event.attempts));

    return this.prisma.$transaction(async (transaction) => {
      const result = await transaction.outboxEvent.updateMany({
        where: this.claimFence(event),
        data: {
          status: deadLetter ? OutboxStatus.DEAD_LETTER : OutboxStatus.FAILED,
          availableAt: nextAvailableAt,
          claimedAt: null,
          failedAt,
          lastError,
        },
      });

      if (result.count !== 1) {
        return false;
      }

      await this.eventService.recordInTransaction(transaction, {
        source: OUTBOX_SOURCE,
        severity: deadLetter ? Severity.CRITICAL : Severity.WARNING,
        eventType: deadLetter
          ? OUTBOX_SYSTEM_EVENT.DEAD_LETTER
          : OUTBOX_SYSTEM_EVENT.RETRY_SCHEDULED,
        message: deadLetter
          ? 'Evento movido para dead letter após falha permanente'
          : 'Retry exponencial agendado para evento',
        metadata: this.eventMetadata(event, {
          lastError,
          nextAvailableAt: deadLetter ? null : nextAvailableAt.toISOString(),
        }),
      });
      if (deadLetter)
        await this.terminateDeadTurn(transaction, event, failedAt);

      return true;
    });
  }

  async retry(eventId: string, adminUserId: string) {
    return this.prisma.$transaction(async (transaction) => {
      const event = await transaction.outboxEvent.findUnique({
        where: {
          id: eventId,
        },
      });

      if (!event) {
        throw new NotFoundException('Evento de outbox não encontrado');
      }

      if (
        event.status !== OutboxStatus.FAILED &&
        event.status !== OutboxStatus.DEAD_LETTER
      ) {
        throw new ConflictException(
          'Somente eventos falhos ou em dead letter podem ser reenfileirados',
        );
      }

      const customerTurn =
        event.eventType === INTERNAL_EVENT.WHATSAPP_MESSAGE_RECEIVED ||
        event.eventType === INTERNAL_EVENT.COACH_ONBOARDING_TEXT_RECEIVED;
      if (customerTurn) {
        const closed =
          event.eventType === INTERNAL_EVENT.WHATSAPP_MESSAGE_RECEIVED
            ? await transaction.$queryRaw<readonly { id: string }[]>`
              SELECT "id" FROM "evolution_inbound_events"
              WHERE "id" = ${event.aggregateId} AND "turnProcessedAt" IS NOT NULL
              LIMIT 1
            `
            : await transaction.$queryRaw<readonly { id: string }[]>`
              SELECT inbox."id" FROM "evolution_inbound_events" inbox
              JOIN "messages" message ON message."instanceName" = inbox."instanceName"
                AND message."externalMessageId" = inbox."externalMessageId"
              JOIN "conversations" conversation ON conversation."id" = message."conversationId"
                AND conversation."userId" = inbox."orderingUserId"
              WHERE message."id" = ${event.aggregateId} AND inbox."turnProcessedAt" IS NOT NULL
              LIMIT 1
            `;
        if (event.status === OutboxStatus.DEAD_LETTER || closed.length > 0)
          throw new ConflictException(
            'Turno encerrado não pode ser reenfileirado; solicite uma nova mensagem ao cliente',
          );
      }

      const recovered = await transaction.outboxEvent.update({
        where: {
          id: event.id,
        },
        data: {
          status: OutboxStatus.PENDING,
          attempts: 0,
          availableAt: new Date(),
          claimedAt: null,
          processedAt: null,
          failedAt: null,
          lastError: null,
        },
      });

      await this.eventService.recordInTransaction(transaction, {
        source: OUTBOX_SOURCE,
        severity: Severity.INFO,
        eventType: OUTBOX_SYSTEM_EVENT.EVENT_RECOVERED,
        message: 'Evento reenfileirado manualmente',
        metadata: this.eventMetadata(recovered, {
          adminUserId,
          previousStatus: event.status,
        }),
      });
      await this.auditService.recordInTransaction(transaction, {
        userId: adminUserId,
        action: 'OUTBOX_RETRIED',
        entityType: 'OUTBOX_EVENT',
        entityId: event.id,
        metadata: {
          eventType: event.eventType,
          previousStatus: event.status,
        },
      });

      return recovered;
    });
  }

  async list(query: ListOutboxEventsDto) {
    const records = await this.prisma.outboxEvent.findMany({
      where: {
        eventType: query.eventType,
        aggregateType: query.aggregateType,
        status: query.status,
        createdAt: this.dateRange(query.from, query.to),
      },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      cursor: query.cursor ? { id: query.cursor } : undefined,
      skip: query.cursor ? 1 : undefined,
      take: query.limit + 1,
    });
    const hasMore = records.length > query.limit;
    const items = hasMore ? records.slice(0, query.limit) : records;

    return {
      items,
      nextCursor: hasMore ? (items.at(-1)?.id ?? null) : null,
    };
  }

  private claimFence(event: OutboxEvent): Prisma.OutboxEventWhereInput {
    if (!event.claimedAt) {
      throw new ConflictException('Evento não possui claim ativo');
    }

    return {
      id: event.id,
      status: OutboxStatus.PROCESSING,
      claimedAt: event.claimedAt,
    };
  }

  /** A dead customer turn never blocks the user's later turns (audited, with one notice). */
  private async terminateDeadTurn(
    transaction: Prisma.TransactionClient,
    event: OutboxEvent,
    at: Date,
  ): Promise<void> {
    const termination = await terminateOrderedTurn(transaction, event, at);
    if (!termination) return;
    await this.eventService.recordInTransaction(transaction, {
      source: OUTBOX_SOURCE,
      severity: Severity.WARNING,
      eventType: OUTBOX_SYSTEM_EVENT.ORDERED_TURN_TERMINATED,
      message: 'Turno encerrado após dead letter; turnos seguintes liberados',
      metadata: this.eventMetadata(event, {
        turnClosed: termination.turnClosed,
        noticeScheduled: termination.noticeScheduled,
      }),
    });
  }

  private eventMetadata(
    event: Pick<
      OutboxEvent,
      'id' | 'eventType' | 'aggregateType' | 'aggregateId' | 'attempts'
    >,
    extra: Prisma.InputJsonObject = {},
  ): Prisma.InputJsonObject {
    return {
      outboxEventId: event.id,
      eventType: event.eventType,
      aggregateType: event.aggregateType,
      aggregateId: event.aggregateId,
      attempts: event.attempts,
      ...extra,
    };
  }

  private dateRange(
    from?: string,
    to?: string,
  ): Prisma.DateTimeFilter | undefined {
    if (!from && !to) {
      return undefined;
    }

    return {
      gte: from ? new Date(from) : undefined,
      lte: to ? new Date(to) : undefined,
    };
  }

  private retryDelayMs(attempts: number): number {
    const exponent = Math.max(0, attempts - 1);
    return Math.min(
      this.getRetryBaseMs() * 2 ** exponent,
      this.getRetryMaxMs(),
    );
  }

  private getBatchSize(): number {
    return this.integerConfig('OUTBOX_BATCH_SIZE', 20, 1, 100);
  }

  private getLeaseMs(): number {
    return this.integerConfig('OUTBOX_LEASE_SECONDS', 120, 30, 3600) * 1_000;
  }

  private getMaxAttempts(): number {
    return this.integerConfig('OUTBOX_MAX_ATTEMPTS', 10, 1, 100);
  }

  private getRetryBaseMs(): number {
    return this.integerConfig('OUTBOX_RETRY_BASE_MS', 1_000, 100, 3_600_000);
  }

  private getRetryMaxMs(): number {
    return this.integerConfig(
      'OUTBOX_RETRY_MAX_MS',
      300_000,
      this.getRetryBaseMs(),
      86_400_000,
    );
  }

  private integerConfig(
    key: string,
    fallback: number,
    min: number,
    max: number,
  ): number {
    const value = Number.parseInt(
      this.configService.get<string>(key, String(fallback)),
      10,
    );

    if (!Number.isInteger(value) || value < min || value > max) {
      throw new ServiceUnavailableException(`${key} possui valor inválido`);
    }

    return value;
  }

  private safeError(error: unknown): string {
    if (error instanceof Error && error.message.trim()) {
      return error.message.trim().slice(0, 2_000);
    }

    return 'Falha não identificada no processamento do evento';
  }
}
