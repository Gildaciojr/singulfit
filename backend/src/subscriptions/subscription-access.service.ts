import {
  ForbiddenException,
  Injectable,
  ServiceUnavailableException,
} from '@nestjs/common';
import { Prisma, SubscriptionStatus } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import {
  paidSubscriptionWindows,
  paidWindowAt,
} from './paid-subscription-coverage.policy';

type DatabaseClient = PrismaService | Prisma.TransactionClient;

const ACCESS_STATUSES = [
  SubscriptionStatus.ACTIVE,
  SubscriptionStatus.PAST_DUE,
];

@Injectable()
export class SubscriptionAccessService {
  constructor(private readonly prisma: PrismaService) {}

  requireAccess(userId: string, at = new Date()) {
    return this.requireAccessInTransaction(this.prisma, userId, at);
  }

  async requireAccessInTransaction(
    client: DatabaseClient,
    userId: string,
    at = new Date(),
  ) {
    return this.checkAccess(client, userId, at, true);
  }

  private async checkAccess(
    client: DatabaseClient,
    userId: string,
    at: Date,
    retry: boolean,
  ): Promise<Prisma.SubscriptionGetPayload<{ include: { plan: true } }>> {
    const subscription = await client.subscription.findFirst({
      where: {
        userId,
        status: {
          in: ACCESS_STATUSES,
        },
      },
      include: {
        plan: true,
      },
      orderBy: {
        updatedAt: 'desc',
      },
    });

    if (!subscription || !subscription.plan.isActive) {
      throw new ForbiddenException('Usuário sem assinatura com acesso');
    }

    const periodEnd =
      subscription.currentPeriodEnd ?? subscription.billingPeriodEnd;

    if (!periodEnd) {
      throw new ServiceUnavailableException(
        'Assinatura sem período de acesso configurado',
      );
    }

    const ended =
      (subscription.endedAt !== null && subscription.endedAt <= at) ||
      (subscription.cancelAtPeriodEnd && periodEnd <= at);

    if (ended || periodEnd <= at) {
      const expired = await this.expire(client, subscription, at);
      if (!expired && retry) return this.checkAccess(client, userId, at, false);
      throw new ForbiddenException('A assinatura do usuário expirou');
    }

    if (subscription.status !== SubscriptionStatus.ACTIVE) {
      throw new ForbiddenException('A assinatura do usuário não está ativa');
    }

    if (subscription.activationInvoiceId) {
      const windows = await paidSubscriptionWindows(
        client,
        subscription.id,
        subscription.plan.billingIntervalCount,
      );
      const window = paidWindowAt(windows, at);
      if (!window)
        throw new ForbiddenException(
          'Nenhum ciclo pago cobre o período de acesso solicitado',
        );
      return {
        ...subscription,
        currentPeriodStart: window.start,
        currentPeriodEnd: window.end,
      };
    }

    return subscription;
  }

  private async expire(
    client: DatabaseClient,
    subscription: {
      id: string;
      version: number;
      currentPeriodEnd: Date | null;
      billingPeriodEnd: Date | null;
      cancelAtPeriodEnd: boolean;
    },
    at: Date,
  ): Promise<boolean> {
    const result = await client.subscription.updateMany({
      where: {
        id: subscription.id,
        version: subscription.version,
        currentPeriodEnd: subscription.currentPeriodEnd,
        billingPeriodEnd: subscription.billingPeriodEnd,
        status: {
          in: ACCESS_STATUSES,
        },
      },
      data: {
        status: subscription.cancelAtPeriodEnd
          ? SubscriptionStatus.CANCELED
          : SubscriptionStatus.EXPIRED,
        endedAt: at,
        version: {
          increment: 1,
        },
      },
    });
    return result.count > 0;
  }
}
