import { isWorkoutEffectAuthorized } from './workout-generation-authorization.policy';

// B5/H4 (23/10): the lexical authorization carries the third-party veto.
describe('lexical workout authorization never acts for a third party', () => {
  it.each([
    'monta um treino pro meu filho',
    'gere um treino de 5 dias pro meu filho',
    'faz uma ficha pra minha esposa',
    'cria um treino pra minha mãe',
  ])('"%s" is not authorized', (text) => {
    expect(isWorkoutEffectAuthorized(text)).toBe(false);
  });
  it.each([
    'gere um treino pra mim',
    'monta um treino pra mim e pra minha esposa',
    'monta meu treino, minha esposa vai junto',
  ])('"%s" stays authorized', (text) => {
    expect(isWorkoutEffectAuthorized(text)).toBe(true);
  });
});
