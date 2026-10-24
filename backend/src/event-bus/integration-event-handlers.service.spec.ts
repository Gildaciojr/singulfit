import {
  MediaType,
  OutboxEvent,
  OutboxStatus,
  ResponseType,
} from '@prisma/client';
import { ActivationJourneyService } from '../activation/activation-journey.service';
import { ActivationOnboardingService } from '../activation/activation-onboarding.service';
import { ProfileAcquisitionInternalRolloutService } from '../context/profile-acquisition/profile-acquisition-internal-rollout.service';
import { CoachCommandService } from '../automation/coach-command.service';
import { AutomationService } from '../automation/automation.service';
import { EvolutionSendService } from '../evolution/evolution-send.service';
import { EvolutionWebhookService } from '../evolution/evolution-webhook.service';
import { NutritionService } from '../nutrition/nutrition.service';
import { NutritionVisionService } from '../nutrition/nutrition-vision.service';
import { ResponseBuilderService } from '../responses/response-builder.service';
import { PagBankWebhookService } from '../webhooks/pagbank-webhook.service';
import { INTERNAL_EVENT } from './event-bus.constants';
import { DeliveryDeferredError } from './delivery-pending.error';
import { COACH_PROACTIVE_SOURCE } from '../automation/coach-proactive.contract';
import { EventHandlerRegistry } from './event-handler.registry';
import { IntegrationEventHandlersService } from './integration-event-handlers.service';
import { SubscriptionLifecycleService } from '../subscriptions/subscription-lifecycle.service';
import { CoachProactiveResponseService } from '../automation/coach-proactive-response.service';
import type { ConversationContinuationService } from '../conversation/runtime/conversation-continuation.service';
import type { AudioConversationService } from '../audio/audio-conversation.service';
import { DeliveryPendingError } from './delivery-pending.error';

describe('IntegrationEventHandlersService', () => {
  it('routes an owned failure follow-up before the generic continuation without bypassing subscription access', async () => {
    const registry = new EventHandlerRegistry();
    const lifecycle = subscriptionLifecycle();
    const coach = {
      processReadOnlyText: jest.fn().mockResolvedValue(false),
      processWorkoutFailureFollowUp: jest.fn().mockResolvedValue(true),
      processCanonicalContinuation: jest.fn(),
    };
    const args = [
      registry,
      {},
      {},
      {},
      {},
      {},
      {},
      coach,
      {},
      {},
      {},
      acquisitionRollout(),
      lifecycle,
    ] as const;
    new IntegrationEventHandlersService(
      ...(args as unknown as ConstructorParameters<
        typeof IntegrationEventHandlersService
      >),
    ).onModuleInit();
    const handler = registry.get(INTERNAL_EVENT.COACH_ONBOARDING_TEXT_RECEIVED);
    if (!handler) throw new Error('Missing handler');
    await handler(
      outboxEvent(INTERNAL_EVENT.COACH_ONBOARDING_TEXT_RECEIVED, {
        userId: 'user',
        messageId: 'frequency',
      }),
    );
    expect(lifecycle.authorizeOrNotify).toHaveBeenCalled();
    expect(coach.processWorkoutFailureFollowUp).toHaveBeenCalledWith({
      userId: 'user',
      messageId: 'frequency',
    });
    expect(coach.processCanonicalContinuation).not.toHaveBeenCalled();
    lifecycle.authorizeOrNotify.mockResolvedValue(false);
    coach.processWorkoutFailureFollowUp.mockClear();
    await handler(
      outboxEvent(INTERNAL_EVENT.COACH_ONBOARDING_TEXT_RECEIVED, {
        userId: 'user',
        messageId: 'expired',
      }),
    );
    expect(coach.processWorkoutFailureFollowUp).not.toHaveBeenCalled();
  });
  it.each(['SENDING', 'FAILED', 'SENT', 'DELIVERED'])(
    'does not start acquisition after an unconfirmed official send: %s',
    async (status) => {
      const registry = new EventHandlerRegistry();
      const sender = { sendText: jest.fn().mockResolvedValue({ status }) };
      const acquisition = acquisitionRollout();
      const args = [
        registry,
        {},
        {},
        {},
        {},
        {},
        sender,
        {},
        {},
        {},
        {},
        acquisition,
        {},
      ] as const;
      new IntegrationEventHandlersService(
        ...(args as unknown as ConstructorParameters<
          typeof IntegrationEventHandlersService
        >),
      ).onModuleInit();
      const handler = registry.get(INTERNAL_EVENT.OUTBOUND_MESSAGE_REQUESTED);
      if (!handler) throw new Error('Handler missing');
      const result = handler(
        outboxEvent(INTERNAL_EVENT.OUTBOUND_MESSAGE_REQUESTED, {
          outboundMessageId: 'outbound-id',
          responseType: ResponseType.PROFILE_ACQUISITION,
        }),
      );
      if (status === 'SENDING')
        await expect(result).rejects.toBeInstanceOf(DeliveryPendingError);
      else if (status === 'FAILED')
        await expect(result).rejects.toThrow('Entrega não confirmada');
      else await expect(result).resolves.toBeUndefined();
      expect(acquisition.authorizeQuestionSend).toHaveBeenCalledWith(
        'outbound-id',
      );
      if (status === 'SENT' || status === 'DELIVERED')
        expect(acquisition.afterOutboundSent).toHaveBeenCalledWith(
          'outbound-id',
        );
      else expect(acquisition.afterOutboundSent).not.toHaveBeenCalled();
    },
  );
  it.each(['SENDING', 'FAILED', 'SENT', 'DELIVERED'])(
    'only confirms actual completed onboarding delivery: %s',
    async (status) => {
      const registry = new EventHandlerRegistry();
      const sender = { sendText: jest.fn().mockResolvedValue({ status }) };
      const args = [
        registry,
        {},
        {},
        {},
        {},
        {},
        sender,
        {},
        {},
        {},
        {},
        {},
        {},
      ] as const;
      new IntegrationEventHandlersService(
        ...(args as unknown as ConstructorParameters<
          typeof IntegrationEventHandlersService
        >),
      ).onModuleInit();
      const handler = registry.get(
        INTERNAL_EVENT.ACTIVATION_ONBOARDING_RESPONSE_REQUESTED,
      );
      if (!handler) throw new Error('Handler missing');
      const result = handler(
        outboxEvent(INTERNAL_EVENT.ACTIVATION_ONBOARDING_RESPONSE_REQUESTED, {
          outboundMessageId: 'outbound-id',
        }),
      );
      if (status === 'SENDING')
        await expect(result).rejects.toBeInstanceOf(DeliveryPendingError);
      else if (status === 'FAILED')
        await expect(result).rejects.toThrow('Entrega não confirmada');
      else await expect(result).resolves.toBeUndefined();
    },
  );
  it('disabled AUDIO answers through the unavailable notice, never transcription or subscription notifications', async () => {
    const registry = new EventHandlerRegistry();
    const lifecycle = subscriptionLifecycle();
    const audio = {
      isEnabledForUser: jest.fn().mockReturnValue(false),
      process: jest.fn(),
      notifyUnavailable: jest.fn().mockResolvedValue(undefined),
    };
    const nutrition = {
      createMealFromMedia: jest.fn().mockResolvedValue({
        id: 'meal-id',
        userId: 'user-id',
        messageId: 'image-message-id',
        mediaFileId: 'image-media-id',
      }),
    };
    const vision = { analyzeMeal: jest.fn().mockResolvedValue(undefined) };
    const handlers = new IntegrationEventHandlersService(
      registry,
      {} as PagBankWebhookService,
      {} as EvolutionWebhookService,
      nutrition as unknown as NutritionService,
      vision as unknown as NutritionVisionService,
      {} as ResponseBuilderService,
      {} as EvolutionSendService,
      {} as CoachCommandService,
      {} as AutomationService,
      {} as ActivationJourneyService,
      {} as ActivationOnboardingService,
      acquisitionRollout() as unknown as ProfileAcquisitionInternalRolloutService,
      lifecycle as unknown as SubscriptionLifecycleService,
      undefined,
      undefined,
      audio as unknown as AudioConversationService,
    );
    handlers.onModuleInit();
    const handler = registry.get(INTERNAL_EVENT.MEDIA_RECEIVED);
    if (!handler) throw new Error('Missing media handler');
    const event = outboxEvent(INTERNAL_EVENT.MEDIA_RECEIVED, {
      userId: 'user-id',
      messageId: 'message-id',
      mediaType: 'AUDIO',
    });
    await handler(event);
    await handler(event);
    expect(audio.isEnabledForUser).toHaveBeenCalledWith('user-id');
    expect(audio.process).not.toHaveBeenCalled();
    // Replays reach the service, which owns per-message idempotency.
    expect(audio.notifyUnavailable).toHaveBeenCalledTimes(2);
    expect(audio.notifyUnavailable).toHaveBeenCalledWith({
      userId: 'user-id',
      messageId: 'message-id',
    });
    expect(lifecycle.authorizeOrNotify).not.toHaveBeenCalled();
    expect(nutrition.createMealFromMedia).not.toHaveBeenCalled();
    await handler(
      outboxEvent(INTERNAL_EVENT.MEDIA_RECEIVED, {
        userId: 'user-id',
        messageId: 'image-message-id',
        mediaFileId: 'image-media-id',
        mediaType: 'IMAGE',
      }),
    );
    expect(audio.isEnabledForUser).toHaveBeenCalledTimes(2);
    expect(audio.process).not.toHaveBeenCalled();
    expect(audio.notifyUnavailable).toHaveBeenCalledTimes(2);
    expect(lifecycle.authorizeOrNotify).toHaveBeenCalledTimes(1);
    expect(nutrition.createMealFromMedia).toHaveBeenCalledTimes(1);
    expect(vision.analyzeMeal).toHaveBeenCalledWith('meal-id', 'user-id');
  });
  it.each([true, false])(
    'uses canonical continuation before proactive legacy only when eligible=%s',
    async (eligible) => {
      const registry = new EventHandlerRegistry();
      const coach = {
        processCanonicalContinuation: jest.fn().mockResolvedValue(eligible),
        processReadOnlyText: jest.fn().mockResolvedValue(false),
      };
      const proactive = {
        capture: jest.fn().mockResolvedValue({ handled: true }),
      };
      const continuations = { enabled: () => eligible };
      const service = new IntegrationEventHandlersService(
        registry,
        {} as PagBankWebhookService,
        {} as EvolutionWebhookService,
        {} as NutritionService,
        {} as NutritionVisionService,
        {} as ResponseBuilderService,
        {} as EvolutionSendService,
        coach as unknown as CoachCommandService,
        {} as AutomationService,
        {} as ActivationJourneyService,
        {} as ActivationOnboardingService,
        acquisitionRollout() as unknown as ProfileAcquisitionInternalRolloutService,
        subscriptionLifecycle() as unknown as SubscriptionLifecycleService,
        proactive as unknown as CoachProactiveResponseService,
        continuations as unknown as ConversationContinuationService,
      );
      service.onModuleInit();
      const handler = registry.get(
        INTERNAL_EVENT.COACH_ONBOARDING_TEXT_RECEIVED,
      );
      if (!handler) throw new Error('Missing inbound handler');
      await handler(
        outboxEvent(INTERNAL_EVENT.COACH_ONBOARDING_TEXT_RECEIVED, {
          userId: 'user',
          messageId: 'message',
        }),
      );
      expect(coach.processCanonicalContinuation).toHaveBeenCalledWith({
        userId: 'user',
        messageId: 'message',
      });
      expect(proactive.capture).toHaveBeenCalledTimes(eligible ? 0 : 1);
    },
  );
  it.each([
    ['PHYSICAL_LIMITATIONS', 'não', false],
    ['TRAINING_ENVIRONMENT', 'Academia', false],
    ['WEEKLY_FREQUENCY', '5 vezes', false],
    ['PHYSICAL_LIMITATIONS', 'não', true],
    ['NO_CONTEXT', 'não', false],
  ] as const)(
    'routes contextual %s answer %s to acquisition (quoted=%s)',
    async (field, text, quoted) => {
      const registry = new EventHandlerRegistry();
      const acquisition = acquisitionRollout();
      const contextual = field !== 'NO_CONTEXT';
      acquisition.captureActiveResponse.mockResolvedValue({
        handled: contextual,
        duplicated: false,
        persisted: true,
        reason: 'CAPTURED',
        cycleId: 'cycle',
        field,
      });
      const coach = {
        shouldHandleBeforeProfileAcquisition: jest
          .fn()
          .mockResolvedValue(false),
        processReadOnlyText: jest.fn().mockResolvedValue(false),
        processUncorrelatedShortReply: jest.fn().mockResolvedValue(!quoted),
        processTextMessage: jest.fn(),
      };
      const proactive = {
        capture: jest.fn().mockResolvedValue({ handled: false }),
      };
      const onboarding = { processTextMessage: jest.fn() };
      const service = new IntegrationEventHandlersService(
        registry,
        {} as PagBankWebhookService,
        {} as EvolutionWebhookService,
        {} as NutritionService,
        {} as NutritionVisionService,
        {} as ResponseBuilderService,
        {} as EvolutionSendService,
        coach as unknown as CoachCommandService,
        {} as AutomationService,
        {} as ActivationJourneyService,
        onboarding as unknown as ActivationOnboardingService,
        acquisition as unknown as ProfileAcquisitionInternalRolloutService,
        subscriptionLifecycle() as unknown as SubscriptionLifecycleService,
        proactive as unknown as CoachProactiveResponseService,
      );
      service.onModuleInit();
      const handler = registry.get(
        INTERNAL_EVENT.COACH_ONBOARDING_TEXT_RECEIVED,
      );
      if (!handler) throw new Error('Missing inbound handler');
      await handler(
        outboxEvent(INTERNAL_EVENT.COACH_ONBOARDING_TEXT_RECEIVED, {
          userId: 'user',
          messageId: `${field}:${text}:${quoted}`,
        }),
      );
      expect(acquisition.captureActiveResponse).toHaveBeenCalledTimes(1);
      if (contextual) {
        expect(coach.processUncorrelatedShortReply).not.toHaveBeenCalled();
        expect(
          coach.shouldHandleBeforeProfileAcquisition,
        ).not.toHaveBeenCalled();
      } else {
        expect(coach.processUncorrelatedShortReply).toHaveBeenCalledTimes(1);
        expect(
          coach.shouldHandleBeforeProfileAcquisition,
        ).toHaveBeenCalledTimes(1);
      }
      expect(coach.processTextMessage).not.toHaveBeenCalled();
      expect(onboarding.processTextMessage).not.toHaveBeenCalled();
    },
  );
  function acquisitionRollout() {
    return {
      captureActiveResponse: jest.fn().mockResolvedValue({
        handled: false,
        duplicated: false,
        persisted: false,
        reason: 'NO_ACTIVE_QUESTION',
        cycleId: null,
        field: null,
      }),
      authorizeQuestionSend: jest.fn().mockResolvedValue(true),
      afterOutboundSent: jest.fn().mockResolvedValue(undefined),
      afterCoachResponseSent: jest.fn().mockResolvedValue(undefined),
    };
  }

  function subscriptionLifecycle() {
    return {
      authorizeOrNotify: jest.fn().mockResolvedValue(true),
      fundedActivation: jest
        .fn()
        .mockResolvedValue({
          currentAccess: true,
          startsAt: new Date('2026-06-01T00:00:00Z'),
        }),
      notifyActivated: jest.fn().mockResolvedValue(undefined),
    };
  }

  function outboxEvent(eventType: string, payload: OutboxEvent['payload']) {
    const at = new Date('2026-06-17T12:00:00.000Z');

    return {
      id: 'outbox-id',
      eventType,
      aggregateType: 'SUBSCRIPTION',
      aggregateId: 'subscription-id',
      payload,
      status: OutboxStatus.PROCESSING,
      attempts: 1,
      availableAt: at,
      claimedAt: at,
      processedAt: null,
      failedAt: null,
      lastError: null,
      createdAt: at,
      updatedAt: at,
    } satisfies OutboxEvent;
  }

  it.each([true, false])(
    'processes a funded cycle with current access %s and always offers its verified notice',
    async (currentAccess) => {
      const registry = new EventHandlerRegistry();
      const activationJourney = {
        processUser: jest.fn().mockResolvedValue({ id: 'activation-id' }),
      };
      const activationOnboarding = {
        processTextMessage: jest.fn(),
      };
      const lifecycle = subscriptionLifecycle();
      lifecycle.fundedActivation.mockResolvedValue({
        currentAccess,
        startsAt: new Date('2026-06-18T00:00:00Z'),
      });
      const handlers = new IntegrationEventHandlersService(
        registry,
        {} as PagBankWebhookService,
        {} as EvolutionWebhookService,
        {} as NutritionService,
        {} as NutritionVisionService,
        {} as ResponseBuilderService,
        {} as EvolutionSendService,
        {} as CoachCommandService,
        {} as AutomationService,
        activationJourney as unknown as ActivationJourneyService,
        activationOnboarding as unknown as ActivationOnboardingService,
        acquisitionRollout() as unknown as ProfileAcquisitionInternalRolloutService,
        lifecycle as unknown as SubscriptionLifecycleService,
      );

      handlers.onModuleInit();
      const handler = registry.get(INTERNAL_EVENT.SUBSCRIPTION_ACTIVATED);

      expect(handler).toBeDefined();

      if (!handler) {
        throw new Error('Handler SUBSCRIPTION_ACTIVATED não registrado');
      }

      await handler(
        outboxEvent(INTERNAL_EVENT.SUBSCRIPTION_ACTIVATED, {
          userId: 'user-id',
          subscriptionId: 'subscription-id',
          invoiceId: 'invoice-id',
          paymentId: 'payment-id',
        }),
      );

      if (currentAccess)
        expect(activationJourney.processUser).toHaveBeenCalledWith('user-id');
      else expect(activationJourney.processUser).not.toHaveBeenCalled();
      expect(lifecycle.notifyActivated).toHaveBeenCalledWith(
        'user-id',
        1,
        false,
        expect.any(Date),
        {
          subscriptionId: 'subscription-id',
          invoiceId: 'invoice-id',
          paymentId: 'payment-id',
          cycleNumber: 1,
        },
      );
    },
  );

  it('B5/H4: suppresses onboarding and notice when no paid cycle covers now', async () => {
    const registry = new EventHandlerRegistry();
    const activationJourney = { processUser: jest.fn() };
    const lifecycle = {
      ...subscriptionLifecycle(),
      fundedActivation: jest.fn().mockResolvedValue(null),
      notifyActivated: jest.fn(),
    };
    const handlers = new IntegrationEventHandlersService(
      registry,
      {} as PagBankWebhookService,
      {} as EvolutionWebhookService,
      {} as NutritionService,
      {} as NutritionVisionService,
      {} as ResponseBuilderService,
      {} as EvolutionSendService,
      {} as CoachCommandService,
      {} as AutomationService,
      activationJourney as unknown as ActivationJourneyService,
      {
        processTextMessage: jest.fn(),
      } as unknown as ActivationOnboardingService,
      acquisitionRollout() as unknown as ProfileAcquisitionInternalRolloutService,
      lifecycle as unknown as SubscriptionLifecycleService,
    );
    handlers.onModuleInit();
    await registry.get(INTERNAL_EVENT.SUBSCRIPTION_ACTIVATED)!(
      outboxEvent(INTERNAL_EVENT.SUBSCRIPTION_ACTIVATED, {
        userId: 'user-id',
        subscriptionId: 'subscription-id',
        cycleNumber: 2,
        invoiceId: 'invoice-id',
        paymentId: 'payment-id',
      }),
    );
    expect(lifecycle.fundedActivation).toHaveBeenCalledWith('user-id', {
      subscriptionId: 'subscription-id',
      invoiceId: 'invoice-id',
      paymentId: 'payment-id',
      cycleNumber: 2,
    });
    expect(activationJourney.processUser).not.toHaveBeenCalled();
    expect(lifecycle.notifyActivated).not.toHaveBeenCalled();
  });

  it('rejects a foreign meal from image handling before Vision or public response', async () => {
    const registry = new EventHandlerRegistry();
    const nutrition = {
      createMealFromMedia: jest.fn().mockResolvedValue({
        id: 'meal-id',
        userId: 'user-b',
        messageId: 'message-id',
        mediaFileId: 'media-id',
      }),
    };
    const vision = { analyzeMeal: jest.fn() };
    const responses = { buildNutritionResponse: jest.fn() };
    const handlers = new IntegrationEventHandlersService(
      registry,
      {} as PagBankWebhookService,
      {} as EvolutionWebhookService,
      nutrition as unknown as NutritionService,
      vision as unknown as NutritionVisionService,
      responses as unknown as ResponseBuilderService,
      {} as EvolutionSendService,
      {} as CoachCommandService,
      {} as AutomationService,
      {} as ActivationJourneyService,
      {} as ActivationOnboardingService,
      acquisitionRollout() as unknown as ProfileAcquisitionInternalRolloutService,
      subscriptionLifecycle() as unknown as SubscriptionLifecycleService,
    );
    handlers.onModuleInit();
    const handler = registry.get(INTERNAL_EVENT.MEDIA_RECEIVED);
    if (!handler) throw new Error('Missing image handler');
    await expect(
      handler(
        outboxEvent(INTERNAL_EVENT.MEDIA_RECEIVED, {
          mediaType: MediaType.IMAGE,
          mediaFileId: 'media-id',
          userId: 'user-id',
          messageId: 'message-id',
        }),
      ),
    ).rejects.toThrow(/ownership mismatch/);
    expect(vision.analyzeMeal).not.toHaveBeenCalled();
    expect(responses.buildNutritionResponse).not.toHaveBeenCalled();
  });

  it('keeps document handling outside image and audio execution', async () => {
    const registry = new EventHandlerRegistry();
    const nutritionService = {
      createMealFromMedia: jest.fn(),
    };
    const activationOnboarding = {
      processTextMessage: jest.fn(),
    };
    const handlers = new IntegrationEventHandlersService(
      registry,
      {} as PagBankWebhookService,
      {} as EvolutionWebhookService,
      nutritionService as unknown as NutritionService,
      {} as NutritionVisionService,
      {} as ResponseBuilderService,
      {} as EvolutionSendService,
      {} as CoachCommandService,
      {} as AutomationService,
      {} as ActivationJourneyService,
      activationOnboarding as unknown as ActivationOnboardingService,
      acquisitionRollout() as unknown as ProfileAcquisitionInternalRolloutService,
      subscriptionLifecycle() as unknown as SubscriptionLifecycleService,
    );

    handlers.onModuleInit();
    const handler = registry.get(INTERNAL_EVENT.MEDIA_RECEIVED);

    if (!handler) {
      throw new Error('Handler MEDIA_RECEIVED não registrado');
    }

    await handler(
      outboxEvent(INTERNAL_EVENT.MEDIA_RECEIVED, {
        mediaType: MediaType.DOCUMENT,
        mediaFileId: 'media-id',
      }),
    );

    expect(nutritionService.createMealFromMedia).not.toHaveBeenCalled();
  });

  it('routes WhatsApp text messages to coach onboarding', async () => {
    const registry = new EventHandlerRegistry();
    const activationOnboarding = {
      processTextMessage: jest.fn().mockResolvedValue({
        handled: true,
        duplicated: false,
        state: 'ASK_HEIGHT',
      }),
    };
    const coachCommand = {
      processTextMessage: jest.fn(),
    };
    const handlers = new IntegrationEventHandlersService(
      registry,
      {} as PagBankWebhookService,
      {} as EvolutionWebhookService,
      {} as NutritionService,
      {} as NutritionVisionService,
      {} as ResponseBuilderService,
      {} as EvolutionSendService,
      coachCommand as unknown as CoachCommandService,
      {} as AutomationService,
      {} as ActivationJourneyService,
      activationOnboarding as unknown as ActivationOnboardingService,
      acquisitionRollout() as unknown as ProfileAcquisitionInternalRolloutService,
      subscriptionLifecycle() as unknown as SubscriptionLifecycleService,
    );

    handlers.onModuleInit();
    const handler = registry.get(INTERNAL_EVENT.COACH_ONBOARDING_TEXT_RECEIVED);

    if (!handler) {
      throw new Error('Handler COACH_ONBOARDING_TEXT_RECEIVED não registrado');
    }

    await handler(
      outboxEvent(INTERNAL_EVENT.COACH_ONBOARDING_TEXT_RECEIVED, {
        userId: 'user-id',
        messageId: 'message-id',
      }),
    );

    expect(activationOnboarding.processTextMessage).toHaveBeenCalledWith({
      userId: 'user-id',
      messageId: 'message-id',
    });
    expect(coachCommand.processTextMessage).not.toHaveBeenCalled();
  });

  it('routes completed onboarding text messages to coach commands', async () => {
    const registry = new EventHandlerRegistry();
    const activationOnboarding = {
      processTextMessage: jest.fn().mockResolvedValue({
        handled: false,
        duplicated: false,
        state: 'PROFILE_COMPLETED',
        reason: 'ONBOARDING_COMPLETED',
      }),
    };
    const coachCommand = {
      processTextMessage: jest.fn().mockResolvedValue({
        handled: true,
        duplicated: false,
        intent: 'DIET',
      }),
    };
    const handlers = new IntegrationEventHandlersService(
      registry,
      {} as PagBankWebhookService,
      {} as EvolutionWebhookService,
      {} as NutritionService,
      {} as NutritionVisionService,
      {} as ResponseBuilderService,
      {} as EvolutionSendService,
      coachCommand as unknown as CoachCommandService,
      {} as AutomationService,
      {} as ActivationJourneyService,
      activationOnboarding as unknown as ActivationOnboardingService,
      acquisitionRollout() as unknown as ProfileAcquisitionInternalRolloutService,
      subscriptionLifecycle() as unknown as SubscriptionLifecycleService,
    );

    handlers.onModuleInit();
    const handler = registry.get(INTERNAL_EVENT.COACH_ONBOARDING_TEXT_RECEIVED);

    if (!handler) {
      throw new Error('Handler COACH_ONBOARDING_TEXT_RECEIVED não registrado');
    }

    await handler(
      outboxEvent(INTERNAL_EVENT.COACH_ONBOARDING_TEXT_RECEIVED, {
        userId: 'user-id',
        messageId: 'message-id',
      }),
    );

    expect(coachCommand.processTextMessage).toHaveBeenCalledWith({
      userId: 'user-id',
      messageId: 'message-id',
    });
  });

  it('continues the original workout request after a persisted clarification answer', async () => {
    const registry = new EventHandlerRegistry();
    const coachCommand = { processTextMessage: jest.fn() };
    const rollout = acquisitionRollout();
    rollout.captureActiveResponse.mockResolvedValueOnce({
      handled: true,
      duplicated: false,
      persisted: true,
      reason: 'ANSWER_PERSISTED',
      cycleId: 'cycle-id',
      field: 'WEEKLY_FREQUENCY',
      continuationMessageId: 'original-workout-message-id',
      originalRequestMessageId: 'root-workout-message-id',
      originalIntent: 'WORKOUT',
    });
    const handlers = new IntegrationEventHandlersService(
      registry,
      {} as PagBankWebhookService,
      {} as EvolutionWebhookService,
      {} as NutritionService,
      {} as NutritionVisionService,
      {} as ResponseBuilderService,
      {} as EvolutionSendService,
      coachCommand as unknown as CoachCommandService,
      {} as AutomationService,
      {} as ActivationJourneyService,
      {} as ActivationOnboardingService,
      rollout as unknown as ProfileAcquisitionInternalRolloutService,
      subscriptionLifecycle() as unknown as SubscriptionLifecycleService,
    );
    handlers.onModuleInit();
    const handler = registry.get(INTERNAL_EVENT.COACH_ONBOARDING_TEXT_RECEIVED);
    if (!handler) throw new Error('Handler não registrado');

    await handler(
      outboxEvent(INTERNAL_EVENT.COACH_ONBOARDING_TEXT_RECEIVED, {
        userId: 'user-id',
        messageId: 'clarification-answer-id',
      }),
    );

    expect(coachCommand.processTextMessage).toHaveBeenCalledTimes(1);
    expect(coachCommand.processTextMessage).toHaveBeenCalledWith({
      userId: 'user-id',
      messageId: 'original-workout-message-id',
      planningContinuation: {
        originalRequestMessageId: 'root-workout-message-id',
        intent: 'WORKOUT',
      },
    });
  });

  it('blocks expired users before acquisition, onboarding and coach runtime', async () => {
    const registry = new EventHandlerRegistry();
    const acquisition = acquisitionRollout();
    const onboarding = { processTextMessage: jest.fn() };
    const coach = { processTextMessage: jest.fn() };
    const lifecycle = subscriptionLifecycle();
    const proactiveResponse = {
      capture: jest.fn().mockResolvedValue({ handled: false }),
    };
    lifecycle.authorizeOrNotify.mockResolvedValue(false);
    const handlers = new IntegrationEventHandlersService(
      registry,
      {} as PagBankWebhookService,
      {} as EvolutionWebhookService,
      {} as NutritionService,
      {} as NutritionVisionService,
      {} as ResponseBuilderService,
      {} as EvolutionSendService,
      coach as unknown as CoachCommandService,
      {} as AutomationService,
      {} as ActivationJourneyService,
      onboarding as unknown as ActivationOnboardingService,
      acquisition as unknown as ProfileAcquisitionInternalRolloutService,
      lifecycle as unknown as SubscriptionLifecycleService,
      proactiveResponse as unknown as CoachProactiveResponseService,
    );
    handlers.onModuleInit();
    const handler = registry.get(INTERNAL_EVENT.COACH_ONBOARDING_TEXT_RECEIVED);
    if (!handler) throw new Error('Handler de texto não registrado');

    await handler(
      outboxEvent(INTERNAL_EVENT.COACH_ONBOARDING_TEXT_RECEIVED, {
        userId: 'user-id',
        messageId: 'expired-message-id',
      }),
    );

    expect(acquisition.captureActiveResponse).not.toHaveBeenCalled();
    expect(onboarding.processTextMessage).not.toHaveBeenCalled();
    expect(proactiveResponse.capture).not.toHaveBeenCalled();
    expect(coach.processTextMessage).not.toHaveBeenCalled();
  });

  it('lets an active internal acquisition cycle consume the expected next message', async () => {
    const registry = new EventHandlerRegistry();
    const activationOnboarding = {
      processTextMessage: jest.fn(),
    };
    const coachCommand = {
      processTextMessage: jest.fn(),
    };
    const acquisition = acquisitionRollout();
    acquisition.captureActiveResponse.mockResolvedValue({
      handled: true,
      duplicated: false,
      persisted: true,
      reason: 'ANSWER_PERSISTED',
      cycleId: 'cycle-id',
      field: 'DESIRED_MEAL_COUNT',
    });
    const handlers = new IntegrationEventHandlersService(
      registry,
      {} as PagBankWebhookService,
      {} as EvolutionWebhookService,
      {} as NutritionService,
      {} as NutritionVisionService,
      {} as ResponseBuilderService,
      {} as EvolutionSendService,
      coachCommand as unknown as CoachCommandService,
      {} as AutomationService,
      {} as ActivationJourneyService,
      activationOnboarding as unknown as ActivationOnboardingService,
      acquisition as unknown as ProfileAcquisitionInternalRolloutService,
      subscriptionLifecycle() as unknown as SubscriptionLifecycleService,
    );
    handlers.onModuleInit();
    const handler = registry.get(INTERNAL_EVENT.COACH_ONBOARDING_TEXT_RECEIVED);
    if (!handler) throw new Error('Handler de texto não registrado');

    await handler(
      outboxEvent(INTERNAL_EVENT.COACH_ONBOARDING_TEXT_RECEIVED, {
        userId: 'admin-id',
        messageId: 'answer-message-id',
      }),
    );

    expect(activationOnboarding.processTextMessage).not.toHaveBeenCalled();
    expect(coachCommand.processTextMessage).not.toHaveBeenCalled();
  });

  it.each(['sim', 'não'])(
    'preserves pending goal handling for %s after acquisition declines',
    async (text) => {
      const registry = new EventHandlerRegistry();
      const acquisition = acquisitionRollout();
      const activationOnboarding = { processTextMessage: jest.fn() };
      const coachCommand = {
        shouldHandleBeforeProfileAcquisition: jest.fn().mockResolvedValue(true),
        processTextMessage: jest.fn().mockResolvedValue({
          handled: true,
          duplicated: false,
          intent: 'DIET',
        }),
      };
      const proactiveResponse = {
        capture: jest.fn().mockResolvedValue({ handled: false }),
      };
      const handlers = new IntegrationEventHandlersService(
        registry,
        {} as PagBankWebhookService,
        {} as EvolutionWebhookService,
        {} as NutritionService,
        {} as NutritionVisionService,
        {} as ResponseBuilderService,
        {} as EvolutionSendService,
        coachCommand as unknown as CoachCommandService,
        {} as AutomationService,
        {} as ActivationJourneyService,
        activationOnboarding as unknown as ActivationOnboardingService,
        acquisition as unknown as ProfileAcquisitionInternalRolloutService,
        subscriptionLifecycle() as unknown as SubscriptionLifecycleService,
        proactiveResponse as unknown as CoachProactiveResponseService,
      );
      handlers.onModuleInit();
      const handler = registry.get(
        INTERNAL_EVENT.COACH_ONBOARDING_TEXT_RECEIVED,
      );
      if (!handler) throw new Error('Handler de texto não registrado');

      await handler(
        outboxEvent(INTERNAL_EVENT.COACH_ONBOARDING_TEXT_RECEIVED, {
          userId: 'user-id',
          messageId: `goal-answer:${text}`,
        }),
      );

      expect(coachCommand.processTextMessage).toHaveBeenCalledTimes(1);
      expect(acquisition.captureActiveResponse).toHaveBeenCalledTimes(1);
      expect(activationOnboarding.processTextMessage).not.toHaveBeenCalled();
      expect(proactiveResponse.capture).toHaveBeenCalledTimes(1);
    },
  );

  it.each([false, true])(
    'routes proactive reply before acquisition and onboarding (freeform=%s)',
    async (freeform) => {
      const registry = new EventHandlerRegistry();
      const acquisition = acquisitionRollout();
      const activationOnboarding = {
        processTextMessage: jest.fn().mockResolvedValue({ handled: false }),
      };
      const coachCommand = {
        shouldHandleBeforeProfileAcquisition: jest
          .fn()
          .mockResolvedValue(false),
        processTextMessage: jest.fn(),
      };
      const proactiveResponse = {
        capture: jest.fn().mockResolvedValue({
          handled: !freeform,
          continueInRuntime: freeform,
          duplicated: false,
          outcome: 'COMPLETED',
        }),
      };
      const handlers = new IntegrationEventHandlersService(
        registry,
        {} as PagBankWebhookService,
        {} as EvolutionWebhookService,
        {} as NutritionService,
        {} as NutritionVisionService,
        {} as ResponseBuilderService,
        {} as EvolutionSendService,
        coachCommand as unknown as CoachCommandService,
        {} as AutomationService,
        {} as ActivationJourneyService,
        activationOnboarding as unknown as ActivationOnboardingService,
        acquisition as unknown as ProfileAcquisitionInternalRolloutService,
        subscriptionLifecycle() as unknown as SubscriptionLifecycleService,
        proactiveResponse as unknown as CoachProactiveResponseService,
      );
      handlers.onModuleInit();
      const handler = registry.get(
        INTERNAL_EVENT.COACH_ONBOARDING_TEXT_RECEIVED,
      );
      if (!handler) throw new Error('Handler de texto não registrado');

      await handler(
        outboxEvent(INTERNAL_EVENT.COACH_ONBOARDING_TEXT_RECEIVED, {
          userId: 'ordinary-user-id',
          messageId: 'proactive-reply-id',
        }),
      );

      expect(acquisition.captureActiveResponse).not.toHaveBeenCalled();
      expect(activationOnboarding.processTextMessage).not.toHaveBeenCalled();
      expect(proactiveResponse.capture).toHaveBeenCalledWith({
        userId: 'ordinary-user-id',
        messageId: 'proactive-reply-id',
      });
      if (freeform)
        expect(coachCommand.processTextMessage).toHaveBeenCalledWith({
          userId: 'ordinary-user-id',
          messageId: 'proactive-reply-id',
          proactiveReply: true,
        });
      else expect(coachCommand.processTextMessage).not.toHaveBeenCalled();
    },
  );

  it('routes an unquoted proactive collision to active profile acquisition', async () => {
    const registry = new EventHandlerRegistry();
    const acquisition = acquisitionRollout();
    acquisition.captureActiveResponse.mockResolvedValue({
      handled: true,
      duplicated: false,
      persisted: true,
    });
    const coachCommand = {
      shouldHandleBeforeProfileAcquisition: jest.fn().mockResolvedValue(false),
      processTextMessage: jest.fn(),
    };
    const proactiveResponse = {
      capture: jest.fn().mockResolvedValue({
        handled: false,
        duplicated: false,
        outcome: null,
      }),
    };
    const handlers = new IntegrationEventHandlersService(
      registry,
      {} as PagBankWebhookService,
      {} as EvolutionWebhookService,
      {} as NutritionService,
      {} as NutritionVisionService,
      {} as ResponseBuilderService,
      {} as EvolutionSendService,
      coachCommand as unknown as CoachCommandService,
      {} as AutomationService,
      {} as ActivationJourneyService,
      {} as ActivationOnboardingService,
      acquisition as unknown as ProfileAcquisitionInternalRolloutService,
      subscriptionLifecycle() as unknown as SubscriptionLifecycleService,
      proactiveResponse as unknown as CoachProactiveResponseService,
    );
    handlers.onModuleInit();
    const handler = registry.get(INTERNAL_EVENT.COACH_ONBOARDING_TEXT_RECEIVED);
    if (!handler) throw new Error('Handler de texto não registrado');

    await handler(
      outboxEvent(INTERNAL_EVENT.COACH_ONBOARDING_TEXT_RECEIVED, {
        userId: 'ordinary-user-id',
        messageId: 'profile-answer-after-reminder-id',
      }),
    );

    expect(proactiveResponse.capture).toHaveBeenCalled();
    expect(acquisition.captureActiveResponse).toHaveBeenCalledWith({
      userId: 'ordinary-user-id',
      messageId: 'profile-answer-after-reminder-id',
    });
    expect(coachCommand.processTextMessage).not.toHaveBeenCalledWith(
      expect.objectContaining({ proactiveReply: true }),
    );
  });

  it('runs acquisition only after the official outbound completes sending', async () => {
    const registry = new EventHandlerRegistry();
    const evolutionSend = {
      sendText: jest
        .fn()
        .mockResolvedValue({ id: 'outbound-id', status: 'SENT' }),
    };
    const acquisition = acquisitionRollout();
    const handlers = new IntegrationEventHandlersService(
      registry,
      {} as PagBankWebhookService,
      {} as EvolutionWebhookService,
      {} as NutritionService,
      {} as NutritionVisionService,
      {} as ResponseBuilderService,
      evolutionSend as unknown as EvolutionSendService,
      {} as CoachCommandService,
      {} as AutomationService,
      {} as ActivationJourneyService,
      {} as ActivationOnboardingService,
      acquisition as unknown as ProfileAcquisitionInternalRolloutService,
      subscriptionLifecycle() as unknown as SubscriptionLifecycleService,
    );
    handlers.onModuleInit();
    const handler = registry.get(INTERNAL_EVENT.OUTBOUND_MESSAGE_REQUESTED);
    if (!handler) throw new Error('Handler outbound não registrado');

    await handler(
      outboxEvent(INTERNAL_EVENT.OUTBOUND_MESSAGE_REQUESTED, {
        outboundMessageId: 'outbound-id',
        responseType: ResponseType.NUTRITION_ANALYSIS,
      }),
    );

    expect(evolutionSend.sendText).toHaveBeenCalledWith('outbound-id');
    expect(acquisition.afterOutboundSent).toHaveBeenCalledWith('outbound-id');
    expect(evolutionSend.sendText.mock.invocationCallOrder[0]).toBeLessThan(
      acquisition.afterOutboundSent.mock.invocationCallOrder[0],
    );
  });

  it('blocks a queued acquisition question before Evolution when rollback is OFF', async () => {
    const registry = new EventHandlerRegistry();
    const evolutionSend = {
      sendText: jest.fn(),
    };
    const acquisition = acquisitionRollout();
    acquisition.authorizeQuestionSend.mockResolvedValue(false);
    const handlers = new IntegrationEventHandlersService(
      registry,
      {} as PagBankWebhookService,
      {} as EvolutionWebhookService,
      {} as NutritionService,
      {} as NutritionVisionService,
      {} as ResponseBuilderService,
      evolutionSend as unknown as EvolutionSendService,
      {} as CoachCommandService,
      {} as AutomationService,
      {} as ActivationJourneyService,
      {} as ActivationOnboardingService,
      acquisition as unknown as ProfileAcquisitionInternalRolloutService,
      subscriptionLifecycle() as unknown as SubscriptionLifecycleService,
    );
    handlers.onModuleInit();
    const handler = registry.get(INTERNAL_EVENT.OUTBOUND_MESSAGE_REQUESTED);
    if (!handler) throw new Error('Handler outbound não registrado');

    await handler(
      outboxEvent(INTERNAL_EVENT.OUTBOUND_MESSAGE_REQUESTED, {
        outboundMessageId: 'question-outbound-id',
        responseType: ResponseType.PROFILE_ACQUISITION,
      }),
    );

    expect(acquisition.authorizeQuestionSend).toHaveBeenCalledWith(
      'question-outbound-id',
    );
    expect(evolutionSend.sendText).not.toHaveBeenCalled();
    expect(acquisition.afterOutboundSent).not.toHaveBeenCalled();
  });

  it('starts contextual workout acquisition only after the legacy coach message was sent', async () => {
    const registry = new EventHandlerRegistry();
    const scheduledFor = new Date('2026-06-17T12:00:01.000Z');
    const sentAt = new Date('2026-06-17T12:03:45.000Z');
    const automation = {
      sendScheduledMessage: jest.fn().mockResolvedValue({
        id: 'scheduled-id',
        status: 'SENT',
        scheduledFor,
        sentAt,
      }),
    };
    const acquisition = acquisitionRollout();
    const handlers = new IntegrationEventHandlersService(
      registry,
      {} as PagBankWebhookService,
      {} as EvolutionWebhookService,
      {} as NutritionService,
      {} as NutritionVisionService,
      {} as ResponseBuilderService,
      {} as EvolutionSendService,
      {} as CoachCommandService,
      automation as unknown as AutomationService,
      {} as ActivationJourneyService,
      {} as ActivationOnboardingService,
      acquisition as unknown as ProfileAcquisitionInternalRolloutService,
      subscriptionLifecycle() as unknown as SubscriptionLifecycleService,
    );
    handlers.onModuleInit();
    const handler = registry.get(INTERNAL_EVENT.AUTOMATION_TRIGGERED);
    if (!handler) throw new Error('Handler de automação não registrado');

    await handler(
      outboxEvent(INTERNAL_EVENT.AUTOMATION_TRIGGERED, {
        scheduledMessageId: 'scheduled-id',
        userId: 'admin-id',
        source: 'WHATSAPP_COACH_COMMAND',
        sourceMessageId: 'workout-request-id',
        intent: 'WORKOUT',
      }),
    );

    expect(acquisition.afterCoachResponseSent).toHaveBeenCalledWith({
      userId: 'admin-id',
      sourceMessageId: 'workout-request-id',
      intent: 'WORKOUT',
      sentAt,
    });
  });

  function automationBatch(sendScheduledMessage: jest.Mock) {
    const registry = new EventHandlerRegistry();
    const acquisition = acquisitionRollout();
    const handlers = new IntegrationEventHandlersService(
      registry,
      {} as PagBankWebhookService,
      {} as EvolutionWebhookService,
      {} as NutritionService,
      {} as NutritionVisionService,
      {} as ResponseBuilderService,
      {} as EvolutionSendService,
      {} as CoachCommandService,
      { sendScheduledMessage } as unknown as AutomationService,
      {} as ActivationJourneyService,
      {} as ActivationOnboardingService,
      acquisition as unknown as ProfileAcquisitionInternalRolloutService,
      subscriptionLifecycle() as unknown as SubscriptionLifecycleService,
    );
    handlers.onModuleInit();
    const handler = registry.get(INTERNAL_EVENT.AUTOMATION_TRIGGERED);
    if (!handler) throw new Error('Automation handler missing');
    const event = (ids: readonly string[], intent = 'WORKOUT') =>
      outboxEvent(INTERNAL_EVENT.AUTOMATION_TRIGGERED, {
        scheduledMessageIds: [...ids],
        source: 'WHATSAPP_COACH_COMMAND',
        sourceMessageId: 'source-id',
        userId: 'user-id',
        intent,
      });
    return { handler, event, acquisition };
  }
  it.each([
    ['WORKOUT', 1],
    ['WORKOUT', 2],
    ['WORKOUT', 3],
    ['DIET', 3],
    ['BOTH', 3],
  ] as const)(
    'awaits each part of a %s %s-part batch and runs acquisition once after completion',
    async (intent, count) => {
      const ids = Array.from({ length: count }, (_, index) => `part-${index}`);
      const observed: string[] = [];
      const releases: (() => void)[] = [];
      const send = jest.fn(
        (id: string) =>
          new Promise((resolve) => {
            observed.push(id);
            releases.push(() =>
              resolve({
                id,
                status: 'SENT',
                sentAt: new Date(),
                scheduledFor: new Date(),
              }),
            );
          }),
      );
      const subject = automationBatch(send);
      const pending = subject.handler(subject.event(ids, intent));
      for (let index = 0; index < count; index++) {
        expect(observed).toEqual(ids.slice(0, index + 1));
        expect(
          subject.acquisition.afterCoachResponseSent,
        ).not.toHaveBeenCalled();
        releases[index]();
        await Promise.resolve();
      }
      await pending;
      expect(observed).toEqual(ids);
      expect(subject.acquisition.afterCoachResponseSent).toHaveBeenCalledTimes(
        1,
      );
    },
  );
  it('fences first-part failure and resumes a partial retry without bypassing unsent parts', async () => {
    const send = jest.fn().mockRejectedValueOnce(new Error('part0 failed'));
    const subject = automationBatch(send);
    const event = subject.event(['part-0', 'part-1', 'part-2']);
    await expect(subject.handler(event)).rejects.toThrow('part0 failed');
    expect(send).toHaveBeenCalledTimes(1);
    expect(subject.acquisition.afterCoachResponseSent).not.toHaveBeenCalled();
    send
      .mockReset()
      .mockResolvedValueOnce({ status: 'SENT' })
      .mockRejectedValueOnce(new Error('part1 failed'));
    await expect(subject.handler(event)).rejects.toThrow('part1 failed');
    expect(send.mock.calls.map((call: readonly string[]) => call[0])).toEqual([
      'part-0',
      'part-1',
    ]);
    expect(subject.acquisition.afterCoachResponseSent).not.toHaveBeenCalled();
    send.mockReset().mockResolvedValue({ status: 'SENT' });
    await subject.handler(event);
    expect(send.mock.calls.map((call: readonly string[]) => call[0])).toEqual([
      'part-0',
      'part-1',
      'part-2',
    ]);
    expect(subject.acquisition.afterCoachResponseSent).toHaveBeenCalledTimes(1);
  });
  it('keeps the trigger of a postponed proactive send instead of losing it (B2, 22/10)', async () => {
    const until = new Date(Date.now() + 3_600_000);
    const send = jest.fn().mockResolvedValue({
      id: 'proactive-id',
      status: 'PENDING',
      scheduledFor: until,
      context: { source: COACH_PROACTIVE_SOURCE },
    });
    const subject = automationBatch(send);
    await expect(
      subject.handler(subject.event(['proactive-id'])),
    ).rejects.toBeInstanceOf(DeliveryDeferredError);
  });
  it.each(['SENDING', 'PENDING', 'FAILED'])(
    'does not overtake an unconfirmed predecessor returned as %s',
    async (status) => {
      const send = jest.fn().mockResolvedValue({ status });
      const subject = automationBatch(send);
      await expect(
        subject.handler(subject.event(['part-0', 'part-1'])),
      ).rejects.toThrow('aguardando confirmação');
      expect(send).toHaveBeenCalledTimes(1);
      expect(subject.acquisition.afterCoachResponseSent).not.toHaveBeenCalled();
    },
  );
  it.each(['DIET', 'WORKOUT', 'BOTH'])(
    'runs acquisition only after the last part of a historical %s single-ID response',
    async (intent) => {
      const send = jest.fn((id: string) =>
        Promise.resolve({
          status: 'SENT',
          context: { partIndex: Number(id.at(-1)), partCount: 3 },
        }),
      );
      const subject = automationBatch(send);
      for (let index = 0; index < 3; index++) {
        await subject.handler(
          outboxEvent(INTERNAL_EVENT.AUTOMATION_TRIGGERED, {
            scheduledMessageId: `legacy-${index}`,
            source: 'WHATSAPP_COACH_COMMAND',
            sourceMessageId: 'source-id',
            userId: 'user-id',
            intent,
          }),
        );
        expect(
          subject.acquisition.afterCoachResponseSent,
        ).toHaveBeenCalledTimes(index === 2 ? 1 : 0);
      }
    },
  );

  it('keeps a blocked historical multipart event retryable instead of losing its final side effect', async () => {
    const send = jest.fn().mockResolvedValue({
      status: 'PENDING',
      context: {
        source: 'WHATSAPP_COACH_COMMAND',
        partIndex: 2,
        partCount: 3,
      },
    });
    const subject = automationBatch(send);
    await expect(
      subject.handler(
        outboxEvent(INTERNAL_EVENT.AUTOMATION_TRIGGERED, {
          scheduledMessageId: 'legacy-last',
          source: 'WHATSAPP_COACH_COMMAND',
          sourceMessageId: 'source-id',
          userId: 'user-id',
          intent: 'DIET',
        }),
      ),
    ).rejects.toThrow('aguardando confirmação');
    expect(subject.acquisition.afterCoachResponseSent).not.toHaveBeenCalled();
  });

  it('does not start DIET acquisition after only the first historical chunk', async () => {
    const send = jest.fn().mockResolvedValue({
      status: 'SENT',
      context: { partIndex: 0, partCount: 3 },
    });
    const subject = automationBatch(send);
    await subject.handler(
      outboxEvent(INTERNAL_EVENT.AUTOMATION_TRIGGERED, {
        scheduledMessageId: 'diet-0',
        source: 'WHATSAPP_COACH_COMMAND',
        sourceMessageId: 'source-id',
        userId: 'user-id',
        intent: 'DIET',
      }),
    );
    expect(subject.acquisition.afterCoachResponseSent).not.toHaveBeenCalled();
  });

  it('allows two independent response batches to start concurrently', async () => {
    const started: string[] = [];
    let release: (() => void) | undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const send = jest.fn(async (id: string) => {
      started.push(id);
      await gate;
      return { status: 'SENT' };
    });
    const subject = automationBatch(send);
    const left = subject.handler(subject.event(['left-0', 'left-1']));
    const right = subject.handler(subject.event(['right-0', 'right-1']));
    expect(started).toEqual(['left-0', 'right-0']);
    release?.();
    await Promise.all([left, right]);
    expect(started).toEqual(['left-0', 'right-0', 'left-1', 'right-1']);
  });

  it('schedules premium kickoff only for onboarding context refresh completion', async () => {
    const registry = new EventHandlerRegistry();
    const automation = {
      scheduleOnboardingKickoff: jest.fn().mockResolvedValue({
        id: 'scheduled-id',
      }),
    };
    const activationOnboarding = {
      processTextMessage: jest.fn(),
    };
    const handlers = new IntegrationEventHandlersService(
      registry,
      {} as PagBankWebhookService,
      {} as EvolutionWebhookService,
      {} as NutritionService,
      {} as NutritionVisionService,
      {} as ResponseBuilderService,
      {} as EvolutionSendService,
      {} as CoachCommandService,
      automation as unknown as AutomationService,
      {} as ActivationJourneyService,
      activationOnboarding as unknown as ActivationOnboardingService,
      acquisitionRollout() as unknown as ProfileAcquisitionInternalRolloutService,
      subscriptionLifecycle() as unknown as SubscriptionLifecycleService,
    );

    handlers.onModuleInit();
    const handler = registry.get(INTERNAL_EVENT.USER_CONTEXT_REFRESH_COMPLETED);

    if (!handler) {
      throw new Error('Handler USER_CONTEXT_REFRESH_COMPLETED não registrado');
    }

    await handler(
      outboxEvent(INTERNAL_EVENT.USER_CONTEXT_REFRESH_COMPLETED, {
        userId: 'user-id',
        refreshKey: 'coach_onboarding:v1:profile:user-id',
        snapshotId: 'snapshot-id',
      }),
    );
    await handler(
      outboxEvent(INTERNAL_EVENT.USER_CONTEXT_REFRESH_COMPLETED, {
        userId: 'user-id',
        refreshKey: 'message-id',
        snapshotId: 'snapshot-id',
      }),
    );
    await handler(
      outboxEvent(INTERNAL_EVENT.USER_CONTEXT_REFRESH_COMPLETED, {
        userId: 'user-id',
        refreshKey: 'coach_onboarding:v1:profile:user-id:correction:reply',
        snapshotId: 'snapshot-id',
      }),
    );

    expect(automation.scheduleOnboardingKickoff).toHaveBeenCalledTimes(1);
    expect(automation.scheduleOnboardingKickoff).toHaveBeenCalledWith(
      'user-id',
      new Date('2026-06-17T12:00:00.000Z'),
    );
  });
});
