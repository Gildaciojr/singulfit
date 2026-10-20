import { isFullPlanReplacementRequest } from './full-plan-replacement.policy';

describe('isFullPlanReplacementRequest', () => {
  it.each([
    'quero outra dieta',
    'crie uma nova dieta',
    'monte outro plano',
    'quero um plano totalmente diferente',
    'faça outro treino',
    'substitua todo o meu treino',
  ])('recognizes a full commercial replacement: %s', (message) => {
    expect(isFullPlanReplacementRequest(message)).toBe(true);
  });

  it.each([
    'troque o arroz da minha dieta',
    'substitua o agachamento',
    'adapte meu treino para 45 minutos',
    'mostre meu plano atual',
  ])('keeps a point maintenance request outside generation: %s', (message) => {
    expect(isFullPlanReplacementRequest(message)).toBe(false);
  });
});

describe('isFullPlanReplacementRequest with repeat requests (audit 20/10)', () => {
  it.each([
    'manda de novo o treino de quarta',
    'me manda o treino de novo',
    'manda outra vez o treino',
    'envia novamente a dieta',
    'mostra mais uma vez meu plano',
  ])('does not treat a repeat request as a replacement: %s', (message) => {
    expect(isFullPlanReplacementRequest(message)).toBe(false);
  });

  it.each([
    'quero um treino novo',
    'gera outro plano',
    'manda outro treino',
    'quero uma dieta nova de novo',
    'faz outro treino de novo',
  ])('still recognizes an explicit new plan: %s', (message) => {
    expect(isFullPlanReplacementRequest(message)).toBe(true);
  });
});
