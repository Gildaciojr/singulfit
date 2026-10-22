import {
  continuationReceiptKey,
  interpretedWorkoutAuthorization,
} from './continuation-semantic-receipt';
import {
  isThirdPartyWorkoutRequest,
  isWorkoutEffectAuthorized,
} from '../../workout/v2/workout-generation-authorization.policy';

const input = {
  userId: 'user-id',
  conversationId: 'conversation-id',
  messageId: 'request-id',
};
function client(payload: unknown) {
  return {
    outboxEvent: {
      findUnique: jest.fn().mockResolvedValue(payload ? { payload } : null),
    },
  };
}
const completed = (evidence: Record<string, unknown>) => ({
  state: 'COMPLETED',
  userId: 'user-id',
  conversationId: 'conversation-id',
  sourceMessageId: 'request-id',
  result: { content: '', evidence },
});

describe('durable semantic receipt -> workout authorization (B1/D3)', () => {
  it('reads the interpreted GENERATE of the owned turn by its durable key', async () => {
    const c = client(
      completed({
        workoutEffect: 'GENERATE',
        workoutRequestQuote: 'pode preparar minha ficha?',
      }),
    );
    await expect(interpretedWorkoutAuthorization(c, input)).resolves.toEqual({
      effect: 'GENERATE',
      requestQuote: 'pode preparar minha ficha?',
      interpreted: true,
    });
    expect(c.outboxEvent.findUnique).toHaveBeenCalledWith({
      where: {
        eventType_aggregateType_aggregateId: {
          eventType: 'CONTINUATION_SEMANTIC_RECEIPT',
          aggregateType: 'CONTINUATION_MESSAGE',
          aggregateId: continuationReceiptKey(
            'user-id',
            'conversation-id',
            'request-id',
            'TEXT',
          ),
        },
      },
      select: { payload: true },
    });
  });

  it.each([
    ['missing receipt', null],
    ['receipt still processing', { ...completed({ workoutEffect: 'GENERATE', workoutRequestQuote: 'x' }), state: 'PROCESSING' }],
    ['foreign owner', { ...completed({ workoutEffect: 'GENERATE', workoutRequestQuote: 'x' }), userId: 'other' }],
    ['safety turn', completed({ safetyAction: 'URGENT_GUIDANCE', workoutEffect: 'GENERATE', workoutRequestQuote: 'x' })],
    ['no effect', completed({ workoutEffect: 'NONE', workoutRequestQuote: 'x' })],
    ['empty quote', completed({ workoutEffect: 'GENERATE', workoutRequestQuote: ' ' })],
  ])('authorizes nothing for a %s', async (_name, payload) => {
    await expect(
      interpretedWorkoutAuthorization(client(payload), input),
    ).resolves.toBeNull();
  });
});

describe('isWorkoutEffectAuthorized with an interpreted span (D3)', () => {
  const interpreted = (requestQuote: string) => ({
    effect: 'GENERATE' as const,
    requestQuote,
    interpreted: true as const,
  });

  it.each([
    'pode preparar minha ficha?',
    'me arruma um treino pra essa semana',
    'bora montar meu treino de hoje',
  ])('accepts "%s" without a closed vocabulary', (text) => {
    expect(isWorkoutEffectAuthorized(text, interpreted(text))).toBe(true);
  });

  it('a span built by code keeps the deterministic recognition', () => {
    const text = 'pode preparar minha ficha?';
    expect(
      isWorkoutEffectAuthorized(text, { effect: 'GENERATE', requestQuote: text }),
    ).toBe(isWorkoutEffectAuthorized(text));
  });

  it.each([
    'monta um treino pra minha esposa',
    'prepara uma ficha para o meu filho',
    'faz um treino pra ela',
  ])('never authorizes a request for someone else: "%s"', (text) => {
    expect(isThirdPartyWorkoutRequest(text)).toBe(true);
    expect(isWorkoutEffectAuthorized(text, interpreted(text))).toBe(false);
  });

  it('the refusal veto wins: "gere um treino. Não, não gere treino nenhum"', () => {
    const text = 'gere um treino. Não, não gere treino nenhum';
    expect(isWorkoutEffectAuthorized(text, interpreted('gere um treino'))).toBe(
      false,
    );
  });

  it('refuses a span that is not literally in the turn', () => {
    expect(
      isWorkoutEffectAuthorized('como foi seu dia?', interpreted('gere um treino')),
    ).toBe(false);
  });

  it('"para o meu treino" is the customer, not a third party', () => {
    expect(isThirdPartyWorkoutRequest('ajusta a ficha para o meu treino de perna')).toBe(false);
  });
});
