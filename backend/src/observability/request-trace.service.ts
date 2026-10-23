import { Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';

/**
 * B4 (23/10): follows one customer request, by its opaque inbound message id,
 * through ordering, generation (AI jobs and persisted plans) and delivery
 * (outbound messages and scheduled replies/notices).
 *
 * Privacy: the trace never returns message text, plan content, phone numbers,
 * credentials or health data. Free-text errors are reduced to a reason code;
 * only ids, statuses, timestamps, counts, token usage and cost are returned.
 *
 * Evidence rule: a stage is DELIVERED only with provider evidence (sentAt and
 * an external id). A queued, scheduled or "SENT" row without evidence stays
 * PENDING or is reported as DELIVERY_UNCONFIRMED — never as success.
 */
export type TraceState = 'PENDING' | 'SUCCEEDED' | 'FAILED' | 'CANCELED' | 'NOT_STARTED';

export interface TraceStage {
  readonly stage: 'ORDERING' | 'GENERATION' | 'PERSISTENCE' | 'DELIVERY';
  readonly state: TraceState;
  readonly reason: string | null;
  readonly at: string | null;
  readonly items: readonly Record<string, unknown>[];
}

export interface RequestTrace {
  readonly requestId: string;
  readonly receivedAt: string;
  readonly direction: string;
  readonly type: string;
  readonly contentLength: number;
  readonly terminal: boolean;
  readonly outcome: TraceState;
  readonly outcomeReason: string | null;
  readonly latencyMs: number | null;
  readonly tokens: number;
  readonly estimatedCostUsd: number;
  readonly stages: readonly TraceStage[];
}

/** Reduce a stored error to a stable code; never echo free text. */
export function traceReasonCode(error: string | null | undefined): string | null {
  if (!error?.trim()) return null;
  const code = /^[A-Z][A-Z0-9_]{3,}(?=$|[\s:.,;(])/u.exec(error.trim());
  if (code) return code[0];
  const named = /^([A-Z][A-Za-z]+(?:Error|Exception))\b/u.exec(error.trim());
  if (named) return named[1].replace(/([a-z])([A-Z])/gu, '$1_$2').toUpperCase();
  return 'UNCLASSIFIED_ERROR';
}

const iso = (value: Date | null | undefined) => (value ? value.toISOString() : null);

function stageState(
  items: readonly { state: TraceState }[],
): TraceState {
  if (items.length === 0) return 'NOT_STARTED';
  if (items.some((item) => item.state === 'PENDING')) return 'PENDING';
  if (items.some((item) => item.state === 'FAILED')) return 'FAILED';
  if (items.every((item) => item.state === 'CANCELED')) return 'CANCELED';
  return 'SUCCEEDED';
}

@Injectable()
export class RequestTraceService {
  constructor(private readonly prisma: PrismaService) {}

  async trace(requestId: string): Promise<RequestTrace> {
    const message = await this.prisma.message.findUnique({
      where: { id: requestId },
      select: {
        id: true,
        direction: true,
        type: true,
        content: true,
        timestamp: true,
        instanceName: true,
        externalMessageId: true,
        conversationId: true,
      },
    });
    if (!message || message.direction !== 'INBOUND')
      throw new NotFoundException('REQUEST_NOT_FOUND');

    const [ingress, events, jobs, outbound, scheduled] = await Promise.all([
      message.externalMessageId
        ? this.prisma.evolutionInboundEvent.findUnique({
            where: {
              instanceName_externalMessageId: {
                instanceName: message.instanceName,
                externalMessageId: message.externalMessageId,
              },
            },
            select: { id: true, turnProcessedAt: true, createdAt: true },
          })
        : Promise.resolve(null),
      this.prisma.outboxEvent.findMany({
        where: {
          OR: [
            { aggregateId: message.id },
            { payload: { path: ['sourceMessageId'], equals: message.id } },
            { payload: { path: ['messageId'], equals: message.id } },
          ],
        },
        select: {
          id: true,
          eventType: true,
          status: true,
          attempts: true,
          availableAt: true,
          processedAt: true,
          failedAt: true,
          lastError: true,
          createdAt: true,
        },
        orderBy: { createdAt: 'asc' },
        take: 50,
      }),
      this.prisma.aIJob.findMany({
        where: { messageId: message.id },
        select: {
          id: true,
          type: true,
          status: true,
          attempts: true,
          createdAt: true,
          startedAt: true,
          completedAt: true,
          failedAt: true,
          error: true,
          usage: { select: { totalTokens: true, estimatedCost: true, model: true } },
          workoutPlan: { select: { id: true, createdAt: true } },
          dietPlan: { select: { id: true, createdAt: true } },
          nutritionPlanV2: { select: { id: true, createdAt: true } },
        },
        orderBy: { createdAt: 'asc' },
        take: 20,
      }),
      this.prisma.outboundMessage.findMany({
        where: { sourceMessageId: message.id },
        select: {
          id: true,
          responseType: true,
          status: true,
          attempts: true,
          externalMessageId: true,
          sentAt: true,
          deliveredAt: true,
          failedAt: true,
          errorMessage: true,
          createdAt: true,
        },
        orderBy: { createdAt: 'asc' },
        take: 20,
      }),
      this.prisma.scheduledMessage.findMany({
        where: {
          conversationId: message.conversationId,
          OR: [
            { context: { path: ['sourceMessageId'], equals: message.id } },
            { context: { path: ['acknowledgedMessageId'], equals: message.id } },
            { context: { path: ['audioSourceMessageId'], equals: message.id } },
          ],
        },
        select: {
          id: true,
          status: true,
          attempts: true,
          scheduledFor: true,
          sentAt: true,
          externalMessageId: true,
          createdAt: true,
          context: true,
          automationRule: { select: { code: true } },
        },
        orderBy: { createdAt: 'asc' },
        take: 20,
      }),
    ]);

    const ordering: TraceStage = (() => {
      const items = events.map((event) => {
        // FAILED is retryable (still pending); only DEAD_LETTER is terminal.
        const state: TraceState =
          event.status === 'PROCESSED'
            ? 'SUCCEEDED'
            : event.status === 'DEAD_LETTER'
              ? 'FAILED'
              : 'PENDING';
        return {
          state,
          id: event.id,
          eventType: event.eventType,
          status: event.status,
          attempts: event.attempts,
          availableAt: iso(event.availableAt),
          processedAt: iso(event.processedAt),
          reason: traceReasonCode(event.lastError),
        };
      });
      const state = ingress?.turnProcessedAt
        ? stageState(items) === 'NOT_STARTED' ? 'SUCCEEDED' : stageState(items)
        : stageState(items);
      return {
        stage: 'ORDERING',
        state,
        reason:
          items.find((item) => item.state === 'FAILED')?.reason ??
          (state === 'PENDING' ? 'EVENT_NOT_PROCESSED' : null),
        at: iso(ingress?.turnProcessedAt),
        items: Object.freeze([
          ...(ingress
            ? [{ ingressId: ingress.id, turnProcessedAt: iso(ingress.turnProcessedAt) }]
            : []),
          ...items,
        ]),
      };
    })();

    const jobItems = jobs.map((job) => ({
      state: (job.status === 'COMPLETED'
        ? 'SUCCEEDED'
        : job.status === 'FAILED'
          ? 'FAILED'
          : 'PENDING') as TraceState,
      id: job.id,
      type: job.type,
      status: job.status,
      attempts: job.attempts,
      durationMs:
        job.startedAt && (job.completedAt ?? job.failedAt)
          ? (job.completedAt ?? job.failedAt)!.getTime() - job.startedAt.getTime()
          : null,
      reason: traceReasonCode(job.error),
      tokens: job.usage.reduce((total, usage) => total + usage.totalTokens, 0),
      models: [...new Set(job.usage.map((usage) => usage.model))],
    }));
    const generation: TraceStage = {
      stage: 'GENERATION',
      state: stageState(jobItems),
      reason: jobItems.find((item) => item.state === 'FAILED')?.reason ?? null,
      at: iso(
        jobs
          .map((job) => job.completedAt ?? job.failedAt)
          .filter((value): value is Date => !!value)
          .sort((a, b) => b.getTime() - a.getTime())[0],
      ),
      items: Object.freeze(jobItems),
    };

    const plans = jobs.flatMap((job) =>
      [
        job.workoutPlan && { kind: 'WORKOUT_PLAN', ...job.workoutPlan },
        job.dietPlan && { kind: 'DIET_PLAN', ...job.dietPlan },
        job.nutritionPlanV2 && { kind: 'NUTRITION_PLAN_V2', ...job.nutritionPlanV2 },
      ]
        .filter((plan): plan is { kind: string; id: string; createdAt: Date } => !!plan)
        .map((plan) => ({
          state: 'SUCCEEDED' as TraceState,
          kind: plan.kind,
          id: plan.id,
          jobId: job.id,
          createdAt: iso(plan.createdAt),
        })),
    );
    const persistence: TraceStage = {
      stage: 'PERSISTENCE',
      state: plans.length
        ? 'SUCCEEDED'
        : generation.state === 'SUCCEEDED'
          ? 'NOT_STARTED'
          : generation.state === 'NOT_STARTED'
            ? 'NOT_STARTED'
            : generation.state,
      reason:
        !plans.length && generation.state === 'FAILED'
          ? 'GENERATION_FAILED'
          : null,
      at: plans[0]?.createdAt ?? null,
      items: Object.freeze(plans),
    };

    const deliveries = [
      ...outbound.map((row) => {
        const evidence = !!row.sentAt && !!row.externalMessageId;
        const state: TraceState =
          row.status === 'FAILED'
            ? 'FAILED'
            : evidence
              ? 'SUCCEEDED'
              : 'PENDING';
        return {
          state,
          channel: 'OUTBOUND_MESSAGE',
          id: row.id,
          responseType: row.responseType,
          status: row.status,
          attempts: row.attempts,
          providerEvidence: evidence,
          sentAt: iso(row.sentAt),
          deliveredAt: iso(row.deliveredAt),
          reason:
            row.status === 'FAILED'
              ? traceReasonCode(row.errorMessage) ?? 'DELIVERY_FAILED'
              : !evidence && (row.status === 'SENT' || row.status === 'DELIVERED')
                ? 'DELIVERY_UNCONFIRMED'
                : null,
        };
      }),
      ...scheduled.map((row) => {
        const evidence = !!row.sentAt && !!row.externalMessageId;
        const state: TraceState =
          row.status === 'CANCELED'
            ? 'CANCELED'
            : row.status === 'FAILED'
              ? 'FAILED'
              : evidence
                ? 'SUCCEEDED'
                : 'PENDING';
        const context =
          row.context && typeof row.context === 'object' && !Array.isArray(row.context)
            ? (row.context as Record<string, unknown>)
            : {};
        return {
          state,
          channel: 'SCHEDULED_MESSAGE',
          id: row.id,
          rule: row.automationRule.code,
          source: typeof context.source === 'string' ? context.source : null,
          status: row.status,
          attempts: row.attempts,
          scheduledFor: iso(row.scheduledFor),
          providerEvidence: evidence,
          sentAt: iso(row.sentAt),
          reason:
            row.status === 'CANCELED'
              ? 'DELIVERY_CANCELED_BY_POLICY'
              : row.status === 'FAILED'
                ? 'DELIVERY_FAILED'
                : !evidence && row.status === 'SENT'
                  ? 'DELIVERY_UNCONFIRMED'
                  : null,
        };
      }),
    ];
    const deliveryState = stageState(deliveries);
    const delivery: TraceStage = {
      stage: 'DELIVERY',
      state: deliveries.some((item) => item.state === 'SUCCEEDED')
        ? deliveries.some((item) => item.state === 'PENDING')
          ? 'PENDING'
          : 'SUCCEEDED'
        : deliveryState,
      reason:
        deliveries.find((item) => item.reason)?.reason ??
        (deliveries.length === 0 ? 'NO_REPLY_SCHEDULED' : null),
      at: iso(
        [...outbound.map((row) => row.sentAt), ...scheduled.map((row) => row.sentAt)]
          .filter((value): value is Date => !!value)
          .sort((a, b) => a.getTime() - b.getTime())[0],
      ),
      items: Object.freeze(deliveries),
    };

    const stages = [ordering, generation, persistence, delivery];
    const failed = stages.find((stage) => stage.state === 'FAILED');
    const pending = stages.some((stage) => stage.state === 'PENDING');
    const delivered = delivery.state === 'SUCCEEDED';
    // The silent-reply defect: the turn finished and nothing was ever queued.
    const silent =
      !failed &&
      !pending &&
      ordering.state === 'SUCCEEDED' &&
      delivery.state === 'NOT_STARTED';
    const outcome: TraceState = failed || silent
      ? 'FAILED'
      : pending
        ? 'PENDING'
        : delivered
          ? 'SUCCEEDED'
          : delivery.state === 'CANCELED'
            ? 'CANCELED'
            : 'PENDING';
    const firstSent = delivery.at ? new Date(delivery.at) : null;
    const tokens = jobItems.reduce((total, job) => total + job.tokens, 0);
    const estimatedCostUsd = jobs
      .flatMap((job) => job.usage)
      .reduce((total, usage) => total + Number(usage.estimatedCost), 0);

    return Object.freeze({
      requestId: message.id,
      receivedAt: message.timestamp.toISOString(),
      direction: message.direction,
      type: message.type,
      contentLength: message.content.length,
      // Terminal = no stage can still change on its own.
      terminal: outcome !== 'PENDING',
      outcome,
      outcomeReason: silent
        ? 'TURN_PROCESSED_WITHOUT_REPLY'
        : failed?.reason ??
        (outcome === 'PENDING'
          ? (stages.find((stage) => stage.state === 'PENDING')?.reason ??
            (delivery.state === 'NOT_STARTED' ? 'NO_REPLY_SCHEDULED' : 'IN_PROGRESS'))
          : outcome === 'CANCELED'
            ? delivery.reason
            : null),
      latencyMs: firstSent ? firstSent.getTime() - message.timestamp.getTime() : null,
      tokens,
      estimatedCostUsd: Math.round(estimatedCostUsd * 1e6) / 1e6,
      stages: Object.freeze(stages),
    });
  }
}
