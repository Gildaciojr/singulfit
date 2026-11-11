import { Body, Controller, Headers, HttpCode, Post } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { AsaasWebhookService } from './asaas-webhook.service';

@Controller('api/v1/webhooks/asaas')
@Throttle({ default: { limit: 120, ttl: 60000 } })
export class AsaasWebhookController {
  constructor(private readonly service: AsaasWebhookService) {}
  @Post()
  @HttpCode(200)
  handle(
    @Headers('asaas-access-token') token: string | undefined,
    @Body() body: unknown,
  ) {
    return this.service.handle(token, body);
  }
}
