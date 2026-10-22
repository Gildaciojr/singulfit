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
