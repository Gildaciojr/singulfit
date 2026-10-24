import { BadRequestException } from '@nestjs/common';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { Prisma, UserRole } from '@prisma/client';
import { AuthService } from './auth.service';
import { RegisterDto } from './dto/register.dto';
import { UsersService } from '../users/users.service';
import { SubscriptionsService } from '../subscriptions/subscriptions.service';
import { JwtTokenService } from './services/jwt-token.service';
import { AuthSessionsService } from './services/auth-sessions.service';
import { AuditService } from '../observability/audit.service';

const registration = {
  name: 'Synthetic consent',
  email: 'consent@synthetic.invalid',
  phone: '+5511999999999',
  password: 'Synthetic-password-123!',
  planType: 'BASIC' as const,
  termsAccepted: true,
  healthDataConsent: true,
};
function setup() {
  const transaction = {} as Prisma.TransactionClient;
  const audit = { recordInTransaction: jest.fn() };
  const users = {
    createUserWith: jest
      .fn()
      .mockImplementation(
        async (
          _data,
          after: (client: Prisma.TransactionClient, userId: string) => unknown,
        ) => ({
          user: { id: 'owner' },
          result: await after(transaction, 'owner'),
        }),
      ),
    updateLastLoginAt: jest
      .fn()
      .mockResolvedValue({ id: 'owner', role: UserRole.USER }),
  };
  const subscriptions = {
    createPendingSubscriptionInTransaction: jest
      .fn()
      .mockResolvedValue({ id: 'subscription' }),
  };
  const sessions = { createSession: jest.fn() };
  const jwt = {
    issueTokenPair: jest
      .fn()
      .mockReturnValue({ accessToken: 'synthetic', refreshToken: 'synthetic' }),
  };
  return {
    audit,
    users,
    subscriptions,
    sessions,
    jwt,
    transaction,
    service: new AuthService(
      users as unknown as UsersService,
      subscriptions as unknown as SubscriptionsService,
      jwt as unknown as JwtTokenService,
      sessions as unknown as AuthSessionsService,
      audit as unknown as AuditService,
    ),
  };
}
describe('A5 registration consent is explicit and versioned', () => {
  it.each([undefined, false, 'true', 1])(
    'rejects absent or non-boolean consent %j at the DTO boundary',
    async (value) => {
      const data = plainToInstance(RegisterDto, {
        ...registration,
        healthDataConsent: value,
      });
      expect(
        (await validate(data)).some(
          (error) => error.property === 'healthDataConsent',
        ),
      ).toBe(true);
    },
  );
  it('does not hash or create an account without both explicit confirmations', async () => {
    const s = setup();
    await expect(
      s.service.register({ ...registration, termsAccepted: false }),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(s.users.createUserWith).not.toHaveBeenCalled();
    expect(s.audit.recordInTransaction).not.toHaveBeenCalled();
  });
  it('records the server document version and purpose in the same registration transaction', async () => {
    const s = setup();
    await s.service.register(registration);
    expect(s.audit.recordInTransaction).toHaveBeenCalledWith(
      s.transaction,
      expect.objectContaining({
        userId: 'owner',
        action: 'CHECKOUT_CONSENT_RECORDED',
        metadata: {
          termsVersion: '2026-10-24',
          privacyVersion: '2026-10-24',
          termsAccepted: true,
          healthDataConsent: true,
          purpose: 'PERSONALIZED_NUTRITION_AND_WORKOUT_COACHING',
          source: 'CHECKOUT_REGISTRATION',
        },
      }),
    );
    expect(s.sessions.createSession).toHaveBeenCalled();
  });
  it('does not create a session if the consent record cannot be persisted', async () => {
    const s = setup();
    s.audit.recordInTransaction.mockRejectedValue(
      new Error('synthetic audit failure'),
    );
    await expect(s.service.register(registration)).rejects.toThrow(
      'synthetic audit failure',
    );
    expect(s.sessions.createSession).not.toHaveBeenCalled();
    expect(s.users.updateLastLoginAt).not.toHaveBeenCalled();
  });
});
