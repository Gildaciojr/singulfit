import { withoutRepeatCues } from './repeat-request.policy';

describe('withoutRepeatCues', () => {
  it.each([
    ['manda de novo o treino de quarta', 'manda o treino de quarta'],
    ['manda outra vez o treino', 'manda o treino'],
    ['envia mais uma vez a dieta', 'envia a dieta'],
    ['mostra o treino novamente', 'mostra o treino'],
  ])('removes the repeat cue from %s', (input, expected) => {
    expect(withoutRepeatCues(input)).toBe(expected);
  });

  it.each([
    'quero um treino novo',
    'gera outro plano',
    'monta uma nova dieta',
    'outra opcao de jantar',
  ])('keeps new/other requests untouched: %s', (input) => {
    expect(withoutRepeatCues(input)).toBe(input);
  });
});
