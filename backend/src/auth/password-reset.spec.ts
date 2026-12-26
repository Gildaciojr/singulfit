import { UnauthorizedException } from '@nestjs/common';
import { UserRole } from '@prisma/client';
import * as bcrypt from 'bcrypt';
import { AuthService } from './auth.service';
import type { UsersService } from '../users/users.service';
import type { SubscriptionsService } from '../subscriptions/subscriptions.service';
import type { JwtTokenService } from './services/jwt-token.service';
import type { AuthSessionsService } from './services/auth-sessions.service';
import type { AuditService } from '../observability/audit.service';

// Simple recovery (owner's choice, 24/10): e-mail + registered WhatsApp,
// no e-mail/SMS message. The error never says which field did not match.
function subject(user: Record<string, unknown> | null) {
  const users = {
    findByEmailForPasswordReset: jest.fn().mockResolvedValue(user),
    resetPassword: jest.fn(),
  };
  const sessions = { createSession: jest.fn() };
  const audit = { record: jest.fn() };
  const service = new AuthService(
    users as unknown as UsersService,
    {} as SubscriptionsService,
    {
      issueTokenPair: jest
        .fn()
        .mockReturnValue({ accessToken: 'a', refreshToken: 'r' }),
    } as unknown as JwtTokenService,
    sessions as unknown as AuthSessionsService,
    audit as unknown as AuditService,
  );
  return { service, users, sessions, audit };
}
const owner = {
  id: 'user-id',
  role: UserRole.USER,
  isActive: true,
  phone: '5562999998888',
  phoneE164: '+5562999998888',
};

describe('password reset by e-mail + WhatsApp', () => {
  it.each(['(62) 99999-8888', '62999998888', '+55 62 99999-8888'])(
    'resets with the registered WhatsApp written as %s',
    async (phone) => {
      const s = subject(owner);
      await expect(
        s.service.resetPassword({
          email: 'cliente@example.com',
          phone,
          newPassword: 'NovaSenha123',
        }),
      ).resolves.toEqual({ tokens: { accessToken: 'a', refreshToken: 'r' } });
      const [userId, hash] = s.users.resetPassword.mock.calls[0];
      expect(userId).toBe('user-id');
      await expect(bcrypt.compare('NovaSenha123', hash)).resolves.toBe(true);
      expect(s.sessions.createSession).toHaveBeenCalled();
      expect(s.audit.record).toHaveBeenCalledWith(
        expect.objectContaining({ action: 'PASSWORD_RESET' }),
      );
    },
  );

  it.each([
    ['another number', owner, '62988887777'],
    ['a short fragment', owner, '8888'],
    ['an unknown e-mail', null, '62999998888'],
    ['an inactive account', { ...owner, isActive: false }, '62999998888'],
  ])('refuses %s without saying which field failed', async (_name, user, phone) => {
    const s = subject(user as Record<string, unknown> | null);
    const attempt = s.service.resetPassword({
      email: 'cliente@example.com',
      phone,
      newPassword: 'NovaSenha123',
    });
    await expect(attempt).rejects.toBeInstanceOf(UnauthorizedException);
    await expect(attempt).rejects.toThrow(
      'Não encontramos uma conta com esse e-mail e esse WhatsApp.',
    );
    expect(s.users.resetPassword).not.toHaveBeenCalled();
  });
});
