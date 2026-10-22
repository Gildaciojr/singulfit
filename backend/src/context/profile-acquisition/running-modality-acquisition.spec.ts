import { CoachProfileAcquisitionField } from '@prisma/client';
import { CoachAdaptiveProfileCollectorService } from '../coach-adaptive-profile-collector.service';
import {
  PROFILE_ACQUISITION_FIELD,
  PROFILE_ACQUISITION_INTENT,
  type ProfileAcquisitionConversationContext,
} from '../coach-adaptive-profile-collector.contract';
import type { CoachProfileSnapshot } from '../coach-profile-snapshot.contract';
import {
  knownDatum,
  routingSnapshot,
  unknownDatum,
} from '../../conversation/tests/conversation-routing.fixtures';
import { CoachProfileFieldRegistryService } from './coach-profile-field-registry.service';
import { ProfileAnswerRecognizerService } from './profile-answer-recognizer.service';
import {
  ProfileQuestionRealizerService,
  ProfileQuestionSpecificationService,
} from './profile-question.service';

const registry = new CoachProfileFieldRegistryService();
const questions = new ProfileQuestionSpecificationService(registry);
const realizer = new ProfileQuestionRealizerService();
const recognizer = new ProfileAnswerRecognizerService(registry);

function runningProfile(
  capacityKm: number | null = null,
): CoachProfileSnapshot {
  const base = routingSnapshot();
  return {
    ...base,
    training: {
      ...base.training,
      preferredModality: knownDatum('RUNNING'),
      currentRunningDistanceKm:
        capacityKm === null ? unknownDatum() : knownDatum(capacityKm),
    },
  };
}

function decide(
  conversationContext: ProfileAcquisitionConversationContext,
  snapshot = runningProfile(),
) {
  return new CoachAdaptiveProfileCollectorService().decide({
    snapshot,
    intent: PROFILE_ACQUISITION_INTENT.WORKOUT_PLAN_REQUEST,
    conversationContext,
    memory: { interactions: [] },
    recentHistory: { currentLogicalTurn: 0, interactions: [] },
  });
}

describe('running modality and capacity acquisition (20/10)', () => {
  describe('collector', () => {
    it.each([
      ['CONFIRM_PROFILE_RUNNING', 'PROFILE_RUNNING_CONFIRMATION'],
      ['OFFER_WALKING', 'RUNNING_CAPACITY_ZERO_WALKING_OFFER'],
    ] as const)(
      'asks the forced %s modality question first and blocks the workout plan',
      (prompt, reason) => {
        const decision = decide({
          runningModalityPrompt: prompt,
          requiresWorkoutCalendar: true,
        });
        expect(decision.selectedCandidate).toMatchObject({
          field: PROFILE_ACQUISITION_FIELD.TRAINING_MODALITY,
          state: 'READY_TO_ASK',
          reason,
        });
        expect(
          decision.readiness.find((item) => item.plan === 'WORKOUT'),
        ).toMatchObject({
          ready: false,
          blockingFields: expect.arrayContaining([
            PROFILE_ACQUISITION_FIELD.TRAINING_MODALITY,
          ]),
        });
      },
    );

    it('never questions a modality the request declared explicitly', () => {
      const decision = decide({
        runningModalityPrompt: 'CONFIRM_PROFILE_RUNNING',
        modality: { value: 'RUNNING', evidence: 'EXPLICIT' },
      });
      expect(
        decision.orderedCandidates.find(
          (item) => item.field === PROFILE_ACQUISITION_FIELD.TRAINING_MODALITY,
        )?.reason,
      ).not.toBe('PROFILE_RUNNING_CONFIRMATION');
    });

    it('still offers walking when running was declared with capacity 0', () => {
      const decision = decide({
        runningModalityPrompt: 'OFFER_WALKING',
        modality: { value: 'RUNNING', evidence: 'EXPLICIT' },
      });
      expect(decision.selectedCandidate?.reason).toBe(
        'RUNNING_CAPACITY_ZERO_WALKING_OFFER',
      );
    });

    it('asks only the current capacity for a general running request', () => {
      const decision = decide({ requiresRunningCapacityProfile: true });
      const capacity = decision.orderedCandidates.find(
        (item) =>
          item.field === PROFILE_ACQUISITION_FIELD.CURRENT_RUNNING_DISTANCE,
      );
      const target = decision.orderedCandidates.find(
        (item) => item.field === PROFILE_ACQUISITION_FIELD.TARGET_DISTANCE,
      );
      expect(capacity).toMatchObject({
        state: 'READY_TO_ASK',
        blocksPlans: ['WORKOUT'],
      });
      expect(target?.state).toBe('NOT_NEEDED');
    });

    it.each([0, 3])(
      'does not ask the capacity again once it is known (%s km)',
      (km) => {
        const decision = decide(
          { requiresRunningCapacityProfile: true },
          runningProfile(km),
        );
        expect(
          decision.orderedCandidates.find(
            (item) =>
              item.field === PROFILE_ACQUISITION_FIELD.CURRENT_RUNNING_DISTANCE,
          )?.state,
        ).toBe('ALREADY_KNOWN');
      },
    );

    it('keeps the distance-goal flow unchanged', () => {
      const decision = decide({ requiresRunningDistanceProfile: true });
      for (const field of [
        PROFILE_ACQUISITION_FIELD.TARGET_DISTANCE,
        PROFILE_ACQUISITION_FIELD.CURRENT_RUNNING_DISTANCE,
      ])
        expect(
          decision.orderedCandidates.find((item) => item.field === field)
            ?.state,
        ).toBe('READY_TO_ASK');
    });
  });

  describe('questions', () => {
    it.each([
      [
        'PROFILE_RUNNING_CONFIRMATION',
        'RUNNING_MODALITY_CONFIRMATION',
        'Seu perfil está como corrida. Quer um treino de corrida? Se preferir, diga: academia, crossfit ou treino em casa.',
      ],
      [
        'RUNNING_CAPACITY_ZERO_WALKING_OFFER',
        'WALKING_OFFER',
        'Para começar a correr com segurança, posso montar um plano de caminhada progressiva. Quer?',
      ],
    ] as const)(
      'realizes %s as %s and restores it from the stored cycle kind',
      (reason, kind, text) => {
        const decision = decide({
          runningModalityPrompt:
            reason === 'PROFILE_RUNNING_CONFIRMATION'
              ? 'CONFIRM_PROFILE_RUNNING'
              : 'OFFER_WALKING',
        });
        expect(decision.selectedCandidate?.reason).toBe(reason);
        const specification = questions.fromDecision(decision);
        expect(specification?.questionKind).toBe(kind);
        expect(realizer.realize(specification!).text).toBe(text);
        expect(
          questions.forCycle(
            CoachProfileAcquisitionField.TRAINING_MODALITY,
            kind,
          ),
        ).toEqual(specification);
      },
    );

    it('asks the capacity in km with an explicit 0 option', () => {
      expect(
        realizer.realize(
          questions.forField(
            CoachProfileAcquisitionField.CURRENT_RUNNING_DISTANCE,
            'MISSING_CONTEXTUAL_FIELD',
          ),
        ).text,
      ).toBe(
        'Hoje você consegue correr quantos km sem parar? Responda com a unidade (ex.: 2 km ou 500 m), ou 0 se ainda não corre.',
      );
    });

    it('keeps an ordinary modality cycle on the default question', () => {
      expect(
        questions.forCycle(
          CoachProfileAcquisitionField.TRAINING_MODALITY,
          'SINGLE_CHOICE',
        ).questionKind,
      ).toBe('SINGLE_CHOICE');
    });
  });

  describe('answers', () => {
    const capacity = (answer: string) =>
      recognizer.recognize(
        questions.forField(
          CoachProfileAcquisitionField.CURRENT_RUNNING_DISTANCE,
          'MISSING_CONTEXTUAL_FIELD',
        ),
        answer,
      );

    it.each([
      ['0', 0],
      ['0 km', 0],
      ['zero', 0],
      ['nada', 0],
      ['não consigo', 0],
      ['não consigo correr', 0],
      ['ainda não corro', 0],
      ['hoje consigo correr 3 km', 3000],
      ['1,5 km', 1500],
    ])('records capacity "%s" as %s meters', (answer, meters) => {
      expect(capacity(answer)).toMatchObject({
        disposition: 'RECOGNIZED',
        value: meters,
      });
    });

    it.each(['20 minutos', 'uns 10 min', '3', 'não sei'])(
      'does not record "%s" as a capacity',
      (answer) => {
        expect(capacity(answer).disposition).not.toBe('RECOGNIZED');
      },
    );

    it('keeps rejecting a 0 km distance goal', () => {
      expect(
        recognizer.recognize(
          questions.forField(
            CoachProfileAcquisitionField.TARGET_DISTANCE,
            'MISSING_CONTEXTUAL_FIELD',
          ),
          '0 km',
        ).disposition,
      ).not.toBe('RECOGNIZED');
    });

    const prompt = (kind: string, answer: string) =>
      recognizer.recognizeModalityPrompt(
        questions.forCycle(
          CoachProfileAcquisitionField.TRAINING_MODALITY,
          kind,
        ),
        answer,
      );

    it.each([
      ['WALKING_OFFER', 'sim', 'RECOGNIZED', 'WALKING'],
      ['WALKING_OFFER', 'pode', 'RECOGNIZED', 'WALKING'],
      ['WALKING_OFFER', 'não', 'DECLINED', undefined],
      ['RUNNING_MODALITY_CONFIRMATION', 'sim', 'RECOGNIZED', 'RUNNING'],
      ['RUNNING_MODALITY_CONFIRMATION', 'corrida', 'RECOGNIZED', 'RUNNING'],
      [
        'RUNNING_MODALITY_CONFIRMATION',
        'academia',
        'RECOGNIZED',
        'GYM_STRENGTH',
      ],
      ['RUNNING_MODALITY_CONFIRMATION', 'força', 'RECOGNIZED', 'GYM_STRENGTH'],
      ['RUNNING_MODALITY_CONFIRMATION', 'não', 'UNKNOWN', undefined],
    ] as const)('%s: "%s" is %s %s', (kind, answer, disposition, value) => {
      const result = prompt(kind, answer);
      expect(result.disposition).toBe(disposition);
      expect(result.value).toBe(value);
      expect(result.confirmationRequired).toBe(false);
    });
  });
});
