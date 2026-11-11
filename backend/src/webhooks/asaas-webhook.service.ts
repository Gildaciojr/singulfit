import {
  BadRequestException,
  Injectable,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { timingSafeEqual } from 'node:crypto';
import { PrismaService } from '../prisma/prisma.service';
import { EventBusService } from '../event-bus/event-bus.service';
import { INTERNAL_EVENT } from '../event-bus/event-bus.constants';
import { AsaasGateway } from '../payments/asaas.gateway';
import { AsaasPaymentsService } from '../payments/asaas-payments.service';
import { WebhookEventsService } from './webhook-events.service';

export const ASAAS_PAYMENT_EVENTS = [
  'PAYMENT_CREATED',
  'PAYMENT_UPDATED',
  'PAYMENT_CONFIRMED',
  'PAYMENT_RECEIVED',
  'PAYMENT_OVERDUE',
  'PAYMENT_DELETED',
  'PAYMENT_RESTORED',
  'PAYMENT_REFUNDED',
  'PAYMENT_PARTIALLY_REFUNDED',
  'PAYMENT_REFUND_IN_PROGRESS',
] as const;

@Injectable()
export class AsaasWebhookService {
  constructor(
    private readonly config: ConfigService,
    private readonly prisma: PrismaService,
    private readonly events: WebhookEventsService,
    private readonly bus: EventBusService,
    private readonly payments: AsaasPaymentsService,
    private readonly gateway: AsaasGateway,
  ) {}

  async handle(token: string | undefined, body: unknown) {
    const expected = this.config.get<string>('ASAAS_WEBHOOK_TOKEN') ?? '';
    if (
      expected.length < 32 ||
      expected.length > 255 ||
      !token ||
      token.length > 512 ||
      Buffer.byteLength(token) !== Buffer.byteLength(expected) ||
      !timingSafeEqual(Buffer.from(token), Buffer.from(expected))
    )
      throw new UnauthorizedException('Webhook não autorizado');
    const environment = this.gateway.environment();
    if (!body || typeof body !== 'object' || Array.isArray(body))
      throw new BadRequestException('Evento Asaas inválido');
    const input = body as {
      id?: unknown;
      event?: unknown;
      payment?: { id?: unknown };
    };
    // Official event IDs can include '&'; treat IDs as opaque printable values.
    if (
      typeof input.id !== 'string' ||
      !/^evt_[\x21-\x7e]{1,200}$/.test(input.id) ||
      typeof input.event !== 'string'
    )
      throw new BadRequestException('Evento Asaas inválido');
    if (!(ASAAS_PAYMENT_EVENTS as readonly string[]).includes(input.event))
      return { received: true, ignored: true };
    if (
      typeof input.payment?.id !== 'string' ||
      !/^pay_[A-Za-z0-9]+$/.test(input.payment.id)
    )
      throw new BadRequestException('Cobrança Asaas inválida');
    const eventId = input.id,
      action = input.event,
      chargeId = input.payment.id;
    const result = await this.prisma.$transaction(async (tx) => {
      const saved = await this.events.recordInTransaction(tx, {
        provider: 'ASAAS',
        eventKey: environment + ':' + eventId,
        providerEventId: eventId,
        resourceType: 'PAYMENT',
        resourceId: chargeId,
        action,
        signatureValid: true,
        liveMode: environment === 'PRODUCTION',
        payload: { id: eventId, event: action, payment: { id: chargeId } },
      });
      if (saved.event.resourceId !== chargeId || saved.event.action !== action)
        throw new BadRequestException(
          'Evento Asaas repetido com vínculo divergente',
        );
      await this.bus.publish(
        {
          eventType: INTERNAL_EVENT.ASAAS_WEBHOOK_RECEIVED,
          aggregateType: 'WEBHOOK_EVENT',
          aggregateId: saved.event.id,
          payload: { webhookEventId: saved.event.id },
        },
        tx,
      );
      return saved;
    });
    return { received: true, queued: true, duplicated: result.duplicated };
  }

  async processQueuedEvent(webhookEventId: string) {
    const event = await this.events.findById(webhookEventId);
    if (!event || event.provider !== 'ASAAS' || !event.resourceId)
      throw new BadRequestException('Evento Asaas persistido inválido');
    if (event.liveMode !== (this.gateway.environment() === 'PRODUCTION'))
      throw new ServiceUnavailableException(
        'ASAAS_WEBHOOK_ENVIRONMENT_MISMATCH',
      );
    if (!(await this.events.claimForProcessing(event.id))) {
      if (event.status === 'PROCESSED' || event.status === 'IGNORED')
        return { outcome: 'ALREADY_PROCESSED' };
      throw new ServiceUnavailableException(
        'Evento Asaas aguardando processamento',
      );
    }
    try {
      const outcome = await this.payments.reconcile(
        event.resourceId,
        event.action ?? undefined,
      );
      if (outcome === 'PAYMENT_NOT_FOUND' || outcome === 'IGNORED_STATUS')
        await this.events.markIgnored(event.id);
      else await this.events.markProcessed(event.id);
      return { outcome };
    } catch {
      await this.events.markFailed(event.id, 'ASAAS_RECONCILIATION_FAILED');
      throw new ServiceUnavailableException('ASAAS_RECONCILIATION_FAILED');
    }
  }
}
