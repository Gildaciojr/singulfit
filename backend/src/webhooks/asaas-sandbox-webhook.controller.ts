import { timingSafeEqual } from 'node:crypto';
import {
  Body,
  Controller,
  Headers,
  HttpCode,
  Post,
  UnauthorizedException,
  BadRequestException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { AsaasSandboxPaymentsService } from '../payments/asaas-sandbox-payments.service';

@Controller('api/v1/webhooks/asaas-sandbox')
export class AsaasSandboxWebhookController {
  constructor(
    private readonly config: ConfigService,
    private readonly service: AsaasSandboxPaymentsService,
  ) {}

  @Post()
  @HttpCode(200)
  async handle(
    @Headers('asaas-access-token') token: string | undefined,
    @Body() body: unknown,
  ) {
    const secret = this.config.get<string>('ASAAS_SANDBOX_WEBHOOK_TOKEN') ?? '';
    if (
      this.config.get<string>('ASAAS_SANDBOX_ENABLED') !== 'true' ||
      secret.length < 32 ||
      !token ||
      token.length > 512 ||
      Buffer.byteLength(secret) !== Buffer.byteLength(token) ||
      !timingSafeEqual(Buffer.from(secret), Buffer.from(token))
    )
      throw new UnauthorizedException('Webhook não autorizado');
    if (!body || typeof body !== 'object')
      throw new BadRequestException('Evento inválido');
    const event = body as {
      id?: unknown;
      event?: unknown;
      payment?: { id?: unknown };
    };
    if (
      typeof event.id !== 'string' ||
      !/^evt_[a-zA-Z0-9_-]{1,200}$/.test(event.id) ||
      typeof event.event !== 'string' ||
      typeof event.payment?.id !== 'string' ||
      !/^pay_[a-zA-Z0-9]+$/.test(event.payment.id)
    )
      throw new BadRequestException('Evento inválido');
    if (
      ![
        'PAYMENT_RECEIVED',
        'PAYMENT_CONFIRMED',
        'PAYMENT_REFUNDED',
        'PAYMENT_REFUND_IN_PROGRESS',
        'PAYMENT_REFUND_REQUESTED',
      ].includes(event.event)
    ) {
      return { accepted: true, ignored: true };
    }
    // Payload never authorizes access: retrieve the canonical charge and use
    // the existing serializable settlement/outbox for duplicate protection.
    return this.service.reconcile(event.payment.id);
  }
}
