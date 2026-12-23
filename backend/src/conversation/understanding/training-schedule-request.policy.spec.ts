import { trainingScheduleRequest } from './training-schedule-request.policy';

describe('trainingScheduleRequest', () => {
  it.each([
    'crossfit hoje e amanhã em casa sem equipamento',
    'hoje crossfit, amanhã em casa só com o peso do corpo',
    'academia hoje e corrida no sábado',
    'segunda musculação e quinta-feira corrida',
    'por favor, crossfit hoje e academia amanhã',
  ])('"%s" asks for the sessions', (text) =>
    expect(trainingScheduleRequest(text)).toBe('SESSIONS'),
  );

  it.each([
    'crossfit hoje ou treino em casa amanhã?',
    'quero um treino de academia ou corrida',
  ])('"%s" is an open choice', (text) =>
    expect(trainingScheduleRequest(text)).toBe('CHOICE'),
  );

  it.each([
    'não quero fazer crossfit hoje nem treinar em casa amanhã',
    'hoje sem academia e amanhã sem corrida',
    'fiz crossfit hoje e corrida ontem',
    'meu irmão quer crossfit hoje e academia amanhã',
    'crossfit hoje e amanhã em casa é pesado?',
    'crossfit hoje e academia amanhã?',
    'academia e corrida',
    'corrida ou corrida',
    'crossfit hoje',
    'hoje e amanhã',
  ])('"%s" is left to the other readers', (text) =>
    expect(trainingScheduleRequest(text)).toBeNull(),
  );
});
