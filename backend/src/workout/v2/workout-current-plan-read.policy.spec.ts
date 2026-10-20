import { isWorkoutCurrentPlanRead } from './workout-current-plan-read.policy';

describe('isWorkoutCurrentPlanRead', () => {
  it.each([
    'Qual é meu treino atual?',
    'Mostre meu treino atual',
    'Quero ver meu treino',
    'Qual é meu treino de hoje?',
    'O que treino hoje?',
    'Como está meu plano de treino ativo?',
    'Status do meu treino',
    'Meu treino',
    'Próximo treino',
    'Meu próximo treino',
    'Sessão 1',
    'Mostre a sessão 7',
    'E a sessão três',
  ])('recognizes the side-effect-free current Workout read: %s', (message) => {
    expect(isWorkoutCurrentPlanRead(message)).toBe(true);
  });

  it.each([
    'quero um novo treino',
    'crie meu próximo treino',
    'troque meu próximo treino',
    'gere outro treino',
    'troque meu treino',
    'adapte meu treino',
    'substitua o agachamento no meu treino',
    'quero treinar 4 vezes por semana',
    'preciso mudar a duração do treino para 45 minutos',
    'altere a modalidade para corrida',
    'monte um treino para academia',
    'Treino em academia, monte um treino de 5 vezes na semana',
    'Monte meu treino 5 vezes por semana',
    'Quero treinar 4 dias na semana',
  ])('rejects Workout creation or mutation: %s', (message) => {
    expect(isWorkoutCurrentPlanRead(message)).toBe(false);
  });

  it.each([undefined, '', 'qual é minha dieta atual?', 'como você está?'])(
    'rejects a non-Workout read: %s',
    (message) => {
      expect(isWorkoutCurrentPlanRead(message)).toBe(false);
    },
  );
});

describe('isWorkoutCurrentPlanRead with repeat requests (audit 20/10)', () => {
  it.each([
    'manda de novo o treino de quarta',
    'Manda de novo o treino de quarta',
    'me manda o treino de quarta',
    'me manda de novo meu treino',
    'reenvia o treino de quarta',
    'reenvie meu treino de hoje',
    'mostra o treino de quarta',
    'manda outra vez o treino de segunda',
    'manda o treino de quarta novamente',
    'envia mais uma vez o treino de sexta',
  ])('reads the current plan: %s', (message) => {
    expect(isWorkoutCurrentPlanRead(message)).toBe(true);
  });

  it.each([
    'quero um treino novo',
    'monta um novo',
    'monta um treino novo de quarta',
    'gera outro plano',
    'manda outro treino de quarta',
    'manda um treino novo pra quarta',
    'monta de novo o treino de quarta',
    'quero uma nova ficha de treino',
    'faz outro treino pra mim',
  ])(
    'keeps an explicit new plan request out of the read path: %s',
    (message) => {
      expect(isWorkoutCurrentPlanRead(message)).toBe(false);
    },
  );
});
