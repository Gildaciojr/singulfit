import { isWorkoutMutationRequest } from './workout-mutation-request.policy';

describe('isWorkoutMutationRequest (audit 20/10: "agora")', () => {
  it.each([
    'monta um treino de pernas agora',
    'Monte um treino pra mim agora',
    'quero um treino agora',
    'preciso de um treino agora',
    'cria um treino de musculação agora',
    'me passa um treino pra fazer agora',
    'treinei agora há pouco',
  ])('does not turn timing into a plan change: %s', (message) => {
    expect(isWorkoutMutationRequest('WORKOUT', message)).toBe(false);
  });

  it.each([
    'agora quero só caminhada',
    'agora tenho só halteres',
    'agora vou treinar em casa',
    'agora não posso mais ir na academia',
    'agora estou com menos tempo',
    'troque o agachamento',
    'adapte meu treino para casa',
    'não tenho barra',
    'só tenho 30 minutos',
    'quero mudar meu treino',
  ])('keeps a declared change to the existing plan: %s', (message) => {
    expect(isWorkoutMutationRequest('WORKOUT', message)).toBe(true);
  });

  it.each([
    ['DIET', 'agora quero só caminhada'],
    ['BOTH', 'troque o agachamento'],
    ['WORKOUT', undefined],
    ['WORKOUT', 'quero um novo plano agora'],
  ] as const)('ignores %s / %s', (intent, message) => {
    expect(isWorkoutMutationRequest(intent, message)).toBe(false);
  });
});
