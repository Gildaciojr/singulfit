import { Module } from '@nestjs/common';
import { BillingModule } from '../billing/billing.module';
import { PagBankModule } from '../pagbank/pagbank.module';
import { PaymentsModule } from '../payments/payments.module';
import { SubscriptionsModule } from '../subscriptions/subscriptions.module';
import { PagBankWebhookService } from './pagbank-webhook.service';
import { WebhookEventsService } from './webhook-events.service';
import { WebhookProcessorService } from './webhook-processor.service';
import { WebhooksController } from './webhooks.controller';
import { AsaasSandboxWebhookController } from './asaas-sandbox-webhook.controller';
import { AsaasWebhookService } from './asaas-webhook.service';
import { AsaasWebhookController } from './asaas-webhook.controller';

@Module({
  imports: [BillingModule, PagBankModule, PaymentsModule, SubscriptionsModule],
  providers: [
    AsaasWebhookService,
    WebhookEventsService,
    PagBankWebhookService,
    WebhookProcessorService,
  ],
  controllers: [
    WebhooksController,
    AsaasSandboxWebhookController,
    AsaasWebhookController,
  ],
  exports: [
    AsaasWebhookService,
    WebhookEventsService,
    PagBankWebhookService,
    WebhookProcessorService,
  ],
})
export class WebhooksModule {}
