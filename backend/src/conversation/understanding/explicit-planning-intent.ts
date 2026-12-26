import { ConversationMessageNormalizerService } from './conversation-message-normalizer.service';
import { ConversationEntityRecognizerService } from './conversation-entity-recognizer.service';
import { ConversationOperationResolverService } from './conversation-operation-resolver.service';
import { ConversationDomainResolverService } from './conversation-domain-resolver.service';
import { ConversationIntentResolverService } from './conversation-intent-resolver.service';
import { affirmativePlanningText } from './planning-request-polarity.policy';
import { trainingScheduleRequest } from './training-schedule-request.policy';

const normalizer = new ConversationMessageNormalizerService();
const entities = new ConversationEntityRecognizerService();
const operations = new ConversationOperationResolverService();
const domains = new ConversationDomainResolverService();
const intents = new ConversationIntentResolverService();

/** Context-free entry recognition uses the same primitives as the runtime. */
export function explicitPlanningIntent(text: string) {
  if (trainingScheduleRequest(text)) return 'WORKOUT_PLAN_REQUEST';
  const input = {
    continuity: {
      currentLogicalTurn: 0,
      activeProfileField: null,
      pendingConfirmation: false,
      targetPlan: null,
    },
  } as const;
  const message = {
    ...normalizer.normalize(affirmativePlanningText(text)),
    question: normalizer.normalize(text).question,
  };
  const recognized = entities.recognize(message);
  const operation = operations.resolve(input, message, recognized);
  const domain = domains.resolve(input, message, recognized, {
    references: [],
    usedRecentHistory: false,
    usedContinuity: false,
    usedProfile: false,
  });
  return intents.resolve(input, operation, domain).intent;
}
