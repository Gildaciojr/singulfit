import { isWorkoutEffectAuthorized } from './workout-generation-authorization.policy';

describe('semantic workout authorization keeps the complete turn subject', () => {
  it.each([
    'Monte um treino para minha esposa',
    'Monte um treino para o meu filho',
    'Monte um treino para ela',
    'Monte um treino pra eles',
  ])('refuses a short quote that omits the third party: %s', (text) => {
    expect(
      isWorkoutEffectAuthorized(text, {
        effect: 'GENERATE',
        requestQuote: 'Monte um treino',
        interpreted: true,
      }),
    ).toBe(false);
  });

  it.each([
    'n\u00e3o quero treinar hoje',
    'hoje n\u00e3o vou treinar n\u00e3o',
    'não quero correr hoje',
    'não quero fazer treino hoje',
    'não quero treinar hoje, obrigado',
    'não quero academia hoje nem corrida no sábado',
    'meu irm\u00e3o quer treino',
  ])('vetoes a wrong model grant for %s', (text) => {
    for (const requestQuote of [text, text.split(' ').at(-1)!])
      expect(
        isWorkoutEffectAuthorized(text, {
          effect: 'GENERATE',
          interpreted: true,
          requestQuote,
        }),
      ).toBe(false);
  });
  it.each([
    'N\u00e3o tenho equipamento, monte um treino para mim',
    'n\u00e3o quero treinar hoje, mas monte um treino para amanh\u00e3',
  ])('allows a separate affirmative request: %s', (text) => {
    expect(
      isWorkoutEffectAuthorized(text, {
        effect: 'GENERATE',
        interpreted: true,
        requestQuote: text,
      }),
    ).toBe(true);
  });
  it('continues accepting a contextual request for the customer', () => {
    expect(
      isWorkoutEffectAuthorized('Pode preparar minha ficha para esta semana?', {
        effect: 'GENERATE',
        requestQuote: 'preparar minha ficha',
        interpreted: true,
      }),
    ).toBe(true);
  });
});
