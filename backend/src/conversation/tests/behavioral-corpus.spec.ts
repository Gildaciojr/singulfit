import { CoachProfileAcquisitionField } from '@prisma/client';
import {
  EFFECT_CORPUS,
  EMBEDDED_FACT_CORPUS,
  PROFILE_ANSWER_CORPUS,
  PROFILE_NON_ANSWER_CORPUS,
  THIRD_PARTY_CORPUS,
  type CorpusEffect,
} from './behavioral-corpus.fixtures';
import { explicitPlanningIntent } from '../understanding/explicit-planning-intent';
import { requestActFrame } from '../understanding/request-act-frame';
import { hasWorkoutEffectRefusal } from '../understanding/planning-request-polarity.policy';
import { isNutritionCurrentPlanRead } from '../../diet/nutrition-current-plan-read.policy';
import { isWorkoutMutationRequest } from '../../automation/workout-mutation-request.policy';
import {
  interpretRequestFacts,
  requestIsForThirdParty,
} from '../../context/profile-acquisition/request-fact-interpretation';
import { CoachProfileFieldRegistryService } from '../../context/profile-acquisition/coach-profile-field-registry.service';
import { ProfileAnswerRecognizerService } from '../../context/profile-acquisition/profile-answer-recognizer.service';
import { ProfileQuestionSpecificationService } from '../../context/profile-acquisition/profile-question.service';

/**
 * B3 (23/10): behavioral corpus of the productive decision path. Each case
 * states the effect the turn must have (generate / read / update / none), not
 * the words a recognizer happens to contain.
 */
function effectOf(text: string): CorpusEffect {
  switch (explicitPlanningIntent(text)) {
    case 'WORKOUT_PLAN_REQUEST':
      return 'GENERATE_WORKOUT';
    case 'WORKOUT_PLAN_UPDATE_REQUEST':
      return 'UPDATE_WORKOUT';
    case 'DIET_PLAN_REQUEST':
      return 'GENERATE_DIET';
    case 'COMBINED_PLAN_REQUEST':
      return 'GENERATE_BOTH';
    case 'CURRENT_PLAN_REQUEST':
      return isNutritionCurrentPlanRead(text) ||
        requestActFrame(text).object === 'DIET'
        ? 'READ_DIET'
        : 'READ_WORKOUT';
    default:
      return 'NO_PLAN_EFFECT';
  }
}

const registry = new CoachProfileFieldRegistryService();
const questions = new ProfileQuestionSpecificationService(registry);
const recognizer = new ProfileAnswerRecognizerService(registry);
const recognize = (field: string, text: string) =>
  recognizer.recognize(
    questions.forField(
      field as CoachProfileAcquisitionField,
      'MISSING_CONTEXTUAL_FIELD',
    ),
    text,
  );

describe('behavioral corpus (B3)', () => {
  it('has at least 200 cases', () => {
    expect(
      EFFECT_CORPUS.length +
        THIRD_PARTY_CORPUS.length +
        PROFILE_ANSWER_CORPUS.length +
        PROFILE_NON_ANSWER_CORPUS.length +
        EMBEDDED_FACT_CORPUS.length,
    ).toBeGreaterThanOrEqual(200);
  });

  describe('effect of the turn', () => {
    it.each(EFFECT_CORPUS.map((k) => [k.tag, k.text, k.effect] as const))(
      '[%s] "%s" -> %s',
      (_tag, text, effect) => {
        expect(effectOf(text)).toBe(effect);
      },
    );
  });

  describe('a refusal is never a mutation', () => {
    it.each(
      EFFECT_CORPUS.filter((k) => k.tag === 'workout-refusal').map((k) => [
        k.text,
      ]),
    )('"%s"', (text) => {
      expect(hasWorkoutEffectRefusal(text)).toBe(true);
      expect(isWorkoutMutationRequest('WORKOUT', text)).toBe(false);
    });
  });

  describe('beneficiary of the request', () => {
    it.each(THIRD_PARTY_CORPUS.map((k) => [k.text, k.thirdParty] as const))(
      '"%s" -> third party %s',
      (text, thirdParty) => {
        expect(requestIsForThirdParty(text)).toBe(thirdParty);
      },
    );
  });

  describe('short profile answers', () => {
    it.each(
      PROFILE_ANSWER_CORPUS.map((k) => [k.field, k.text, k.value] as const),
    )('%s "%s" -> %j', (field, text, value) => {
      expect(recognize(field, text)).toMatchObject({
        disposition: 'RECOGNIZED',
        value,
      });
    });
    it.each(PROFILE_NON_ANSWER_CORPUS.map((k) => [k.field, k.text] as const))(
      '%s "%s" is not recorded',
      (field, text) => {
        expect(recognize(field, text).disposition).not.toBe('RECOGNIZED');
      },
    );
  });

  describe('facts embedded in the request', () => {
    it.each(EMBEDDED_FACT_CORPUS.map((k) => [k.text, k] as const))(
      '"%s"',
      (text, k) => {
        const { facts } = interpretRequestFacts(text);
        if ('environment' in k) expect(facts.environment).toBe(k.environment);
        if ('weeklyFrequency' in k)
          expect(facts.weeklyFrequency ?? null).toBe(k.weeklyFrequency);
      },
    );
  });
});
