import {
  BadGatewayException,
  ConflictException,
  ForbiddenException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { AITextOperationError } from '../ai/ai.service';
import {
  describePlanningFailure,
  redactFailureText,
  redactedStack,
} from './planning-failure-log';

describe('describePlanningFailure', () => {
  it('reports class and Prisma code for a known request error', () => {
    const error = new Prisma.PrismaClientKnownRequestError(
      'Unique constraint failed on the fields: (`operationKey`)',
      { code: 'P2002', clientVersion: '5.22.0' },
    );
    expect(describePlanningFailure(error)).toEqual({
      errorClass: 'PrismaClientKnownRequestError',
      code: 'P2002',
      message: 'Unique constraint failed on the fields: (`operationKey`)',
      causeClass: null,
      causeCode: null,
    });
  });

  it('never logs a Prisma validation message, which echoes query arguments', () => {
    const error = new Prisma.PrismaClientValidationError(
      'Invalid `prisma.message.create()` invocation: { content: "minha lesão no joelho" }',
      { clientVersion: '5.22.0' },
    );
    expect(describePlanningFailure(error)).toMatchObject({
      errorClass: 'PrismaClientValidationError',
      message: null,
    });
  });

  it.each([
    [new ForbiddenException('assinatura inativa'), 'HTTP_403'],
    [new ConflictException('plano mudou'), 'HTTP_409'],
    [new BadGatewayException('Treino V2 reprovado: SAFETY'), 'HTTP_502'],
  ])('maps Nest exceptions to an HTTP code (%#)', (error, code) => {
    expect(describePlanningFailure(error).code).toBe(code);
  });

  it('describes the provider cause of a bounded AI operation failure', () => {
    const cause = Object.assign(new Error('Request timed out'), {
      code: 'ETIMEDOUT',
    });
    expect(
      describePlanningFailure(new AITextOperationError(cause, undefined, 1)),
    ).toMatchObject({
      errorClass: 'AITextOperationError',
      message: 'Bounded text operation failed',
      causeClass: 'Error',
      causeCode: 'ETIMEDOUT',
    });
  });

  it('handles non-Error throws', () => {
    expect(describePlanningFailure('boom')).toEqual({
      errorClass: 'string',
      code: null,
      message: null,
      causeClass: null,
      causeCode: null,
    });
  });
});

describe('redactFailureText', () => {
  it.each([
    ['falha ao notificar +55 (11) 99999-0000', 'falha ao notificar [digits]'],
    ['user 5511999990000 sem conversa', 'user [digits] sem conversa'],
    ['contato fulano@example.com falhou', 'contato [email] falhou'],
    ['codigo P2034 em 3 tentativas', 'codigo P2034 em 3 tentativas'],
  ])('masks personal identifiers in %s', (input, expected) => {
    expect(redactFailureText(input)).toBe(expected);
  });

  it('bounds the logged text', () => {
    expect(redactFailureText('x'.repeat(500))).toHaveLength(203);
  });
});

describe('redactedStack', () => {
  it('keeps frames but drops the message line', () => {
    const error = new Error('telefone 11999990000 e texto do usuário');
    const stack = redactedStack(error)!;
    expect(stack.startsWith('Error\n')).toBe(true);
    expect(stack).not.toContain('11999990000');
    expect(stack).not.toContain('texto do usuário');
    expect(stack).toMatch(/\n\s+at\s/u);
  });
});
