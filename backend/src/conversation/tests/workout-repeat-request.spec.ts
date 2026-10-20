import { ConversationOperationResolverService } from '../understanding/conversation-operation-resolver.service';
import { ConversationMessageNormalizerService } from '../understanding/conversation-message-normalizer.service';
import { isWorkoutEffectAuthorized } from '../../workout/v2/workout-generation-authorization.policy';

function resolve(text: string) {
  return new ConversationOperationResolverService().resolve(
    {
      continuity: {
        currentLogicalTurn: 0,
        activeProfileField: null,
        pendingConfirmation: false,
        targetPlan: null,
      },
    },
    new ConversationMessageNormalizerService().normalize(text),
  );
}

describe('Repeat requests read the current Workout (audit 20/10)', () => {
  it.each([
    'manda de novo o treino de quarta',
    'Me manda de novo o treino de quarta',
    'reenvia o treino de quarta',
    'mostra o treino de quarta',
    'manda outra vez o treino de segunda',
  ])('presents the current plan without generating: %s', (text) => {
    const operation = resolve(text);
    expect(operation.operation).toBe('PRESENT_CURRENT_PLAN');
    expect(operation.candidates).not.toContain('GENERATE_PLAN');
    expect(isWorkoutEffectAuthorized(text)).toBe(false);
  });

  it.each([
    'quero um treino novo',
    'gera outro plano de treino',
    'monta um treino novo pra mim',
  ])('keeps an explicit new plan request generative: %s', (text) => {
    expect(resolve(text).candidates).toContain('GENERATE_PLAN');
  });
});
