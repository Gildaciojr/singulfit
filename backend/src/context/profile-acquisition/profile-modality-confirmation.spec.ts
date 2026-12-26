import { CoachProfileAcquisitionField } from '@prisma/client';
import { CoachAdaptiveProfileCollectorService } from '../coach-adaptive-profile-collector.service';
import {
  PROFILE_ACQUISITION_FIELD,
  PROFILE_ACQUISITION_INTENT,
  type ConfirmableProfileModality,
  type ProfileAcquisitionConversationContext,
} from '../coach-adaptive-profile-collector.contract';
import type { CoachProfileSnapshot } from '../coach-profile-snapshot.contract';
import {
  knownDatum,
  routingSnapshot,
} from '../../conversation/tests/conversation-routing.fixtures';
import { CoachProfileFieldRegistryService } from './coach-profile-field-registry.service';
import { ProfileAnswerRecognizerService } from './profile-answer-recognizer.service';
import {
  ProfileQuestionRealizerService,
  ProfileQuestionSpecificationService,
} from './profile-question.service';
import {
  modalityAcceptedByYes,
  modalityPromptKind,
} from './profile-acquisition.contract';

// Owner rule (22/10): a workout request that names no modality never assumes
// the saved one; the coach asks, naming the profile modality and the others.
const registry = new CoachProfileFieldRegistryService();
const questions = new ProfileQuestionSpecificationService(registry);
const realizer = new ProfileQuestionRealizerService();
const recognizer = new ProfileAnswerRecognizerService(registry);

function profile(modality: string): CoachProfileSnapshot {
  const base = routingSnapshot();
  return {
    ...base,
    training: { ...base.training, preferredModality: knownDatum(modality) },
  };
}

function decide(
  conversationContext: ProfileAcquisitionConversationContext,
  snapshot: CoachProfileSnapshot,
) {
  return new CoachAdaptiveProfileCollectorService().decide({
    snapshot,
    intent: PROFILE_ACQUISITION_INTENT.WORKOUT_PLAN_REQUEST,
    conversationContext,
    memory: { interactions: [] },
    recentHistory: { currentLogicalTurn: 0, interactions: [] },
  });
}

describe('profile modality confirmation for any saved modality (B1/D2)', () => {
  it.each([
    ['GYM_STRENGTH', 'Seu perfil está como academia. Quer um treino de academia? Se preferir, diga: crossfit, corrida na rua ou treino em casa.'],
    ['CROSSFIT', 'Seu perfil está como crossfit. Quer um treino de crossfit? Se preferir, diga: academia, corrida na rua ou treino em casa.'],
    ['HOME_WORKOUT', 'Seu perfil está como treino em casa. Quer um treino em casa? Se preferir, diga: academia, crossfit ou corrida na rua.'],
  ] as const)(
    'asks first, naming the saved %s and the alternatives',
    (modality, text) => {
      const decision = decide(
        {
          runningModalityPrompt: 'CONFIRM_PROFILE_MODALITY',
          profileModalityToConfirm: modality,
          requiresWorkoutCalendar: true,
        },
        profile(modality),
      );
      expect(decision.selectedCandidate).toMatchObject({
        field: PROFILE_ACQUISITION_FIELD.TRAINING_MODALITY,
        reason: 'PROFILE_MODALITY_CONFIRMATION',
      });
      expect(decision.profileModalityToConfirm).toBe(modality);
      const specification = questions.fromDecision(decision);
      expect(specification?.questionKind).toBe(
        `MODALITY_CONFIRMATION_${modality}`,
      );
      expect(specification && realizer.realize(specification).text).toBe(text);
    },
  );

  it('never questions a modality that the request declared explicitly', () => {
    const decision = decide(
      {
        runningModalityPrompt: 'CONFIRM_PROFILE_MODALITY',
        profileModalityToConfirm: 'GYM_STRENGTH',
        modality: { value: 'GYM', evidence: 'EXPLICIT' },
      },
      profile('GYM_STRENGTH'),
    );
    expect(decision.selectedCandidate?.reason).not.toBe(
      'PROFILE_MODALITY_CONFIRMATION',
    );
    expect(decision.profileModalityToConfirm).toBeUndefined();
  });

  describe('answers', () => {
    const asked = (modality: ConfirmableProfileModality) =>
      questions.forCycle(
        CoachProfileAcquisitionField.TRAINING_MODALITY,
        `MODALITY_CONFIRMATION_${modality}`,
      );

    it.each(['sim', 'isso mesmo', 'pode'])(
      '"%s" keeps the saved modality that was asked',
      (answer) => {
        expect(
          recognizer.recognizeModalityPrompt(asked('GYM_STRENGTH'), answer),
        ).toMatchObject({ disposition: 'RECOGNIZED', value: 'GYM_STRENGTH' });
      },
    );

    it.each([
      ['crossfit', 'CROSSFIT'],
      ['quero corrida', 'RUNNING'],
      ['hoje prefiro treino em casa', 'HOME_WORKOUT'],
      ['academia', 'GYM_STRENGTH'],
    ])('"%s" chooses %s', (answer, value) => {
      expect(
        recognizer.recognizeModalityPrompt(asked('GYM_STRENGTH'), answer),
      ).toMatchObject({ disposition: 'RECOGNIZED', value });
    });

    it.each([
      ['Não quero academia, prefiro treinar em casa', 'HOME_WORKOUT'],
      ['Não quero musculação, hoje vou correr', 'RUNNING'],
      ['Casa não, prefiro o box', 'CROSSFIT'],
      ['Hoje não vou correr, vou fazer musculação', 'GYM_STRENGTH'],
    ])('respects the affirmed choice in "%s"', (answer, value) => {
      expect(recognizer.recognizeModalityPrompt(asked('GYM_STRENGTH'), answer))
        .toMatchObject({ disposition: 'RECOGNIZED', value });
    });

    it.each(['não quero academia', 'academia hoje e corrida no sábado', 'vou ao casamento'])(
      'does not save a single modality for "%s"', answer => {
        expect(recognizer.recognizeModalityPrompt(asked('GYM_STRENGTH'), answer).value).toBeUndefined();
      },
    );

    it('a plain "não" names no modality, so the question is asked again', () => {
      expect(
        recognizer.recognizeModalityPrompt(asked('CROSSFIT'), 'não')
          .disposition,
      ).not.toBe('RECOGNIZED');
    });

    it('restores the exact question from the stored cycle kind', () => {
      expect(asked('CROSSFIT').questionKind).toBe(
        'MODALITY_CONFIRMATION_CROSSFIT',
      );
      expect(modalityPromptKind('MODALITY_CONFIRMATION_OTHER')).toBeNull();
      expect(modalityPromptKind('SINGLE_CHOICE')).toBeNull();
      expect(modalityAcceptedByYes('RUNNING_MODALITY_CONFIRMATION')).toBe(
        'RUNNING',
      );
      expect(modalityAcceptedByYes('WALKING_OFFER')).toBe('WALKING');
    });
  });
});
