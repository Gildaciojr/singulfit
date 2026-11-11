import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { BillingModule } from '../billing/billing.module';
import { PagBankModule } from '../pagbank/pagbank.module';
import { SubscriptionsModule } from '../subscriptions/subscriptions.module';
import { PaymentsService } from './payments.service';
import { PaymentsController } from './payments.controller';
import { PixPaymentsService } from './pix-payments.service';
import { CreditCardPaymentsService } from './credit-card-payments.service';
import { PaymentSettlementService } from './payment-settlement.service';
import { AsaasSandboxPaymentsService } from './asaas-sandbox-payments.service';
import { AsaasSandboxController } from './asaas-sandbox.controller';
import { AsaasGateway } from './asaas.gateway';
import { AsaasPaymentsService } from './asaas-payments.service';

@Module({
  imports: [AuthModule, BillingModule, PagBankModule, SubscriptionsModule],
  providers: [
    AsaasGateway,
    AsaasPaymentsService,
    AsaasSandboxPaymentsService,
    PaymentsService,
    PixPaymentsService,
    CreditCardPaymentsService,
    PaymentSettlementService,
  ],
  controllers: [PaymentsController, AsaasSandboxController],
  exports: [
    AsaasGateway,
    AsaasPaymentsService,
    AsaasSandboxPaymentsService,
    PaymentsService,
    PixPaymentsService,
    CreditCardPaymentsService,
    PaymentSettlementService,
  ],
})
export class PaymentsModule {}
