import {
  BadRequestException,
  Injectable,
  Logger,
  PayloadTooLargeException,
  ServiceUnavailableException,
} from '@nestjs/common';
import {
  MediaType,
  MessageType,
  Prisma,
  SubscriptionStatus,
  WebhookStatus,
} from '@prisma/client';
import { phoneFromRemoteJid } from '../common/phone-number.util';
import { EventBusService } from '../event-bus/event-bus.service';
import { INTERNAL_EVENT } from '../event-bus/event-bus.constants';
import { MediaService } from '../storage/media.service';
import { SubscriptionsService } from '../subscriptions/subscriptions.service';
import { UsersService } from '../users/users.service';
import { ConversationsService } from '../whatsapp/conversations.service';
import { MessagesService } from '../whatsapp/messages.service';
import { EvolutionGateway } from './evolution.gateway';
import { PrismaService } from '../prisma/prisma.service';
import {
  admitOrderedText,
  ingressOrderingRequired,
} from '../activation/onboarding-ingress-order';
import {
  EvolutionInboundMessage,
  EvolutionWebhookResult,
} from './interfaces/evolution-api.interface';
import {
  UNSUPPORTED_MESSAGE_COOLDOWN_MS,
  UNSUPPORTED_MESSAGE_REPLY,
  UNSUPPORTED_MESSAGE_SOURCE,
  UnsupportedMessageKind,
  unsupportedMessageKind,
  unsupportedMessageNeedsReply,
} from './unsupported-message.policy';
import { requestedDeliveryRule } from '../automation/requested-delivery-rule';

@Injectable()
export class EvolutionWebhookService {
  private readonly logger = new Logger(EvolutionWebhookService.name);
  constructor(
    private readonly evolutionGateway: EvolutionGateway,
    private readonly usersService: UsersService,
    private readonly subscriptionsService: SubscriptionsService,
    private readonly conversationsService: ConversationsService,
    private readonly messagesService: MessagesService,
    private readonly mediaService: MediaService,
    private readonly prisma: PrismaService,
    private readonly eventBus: EventBusService,
  ) {}

  async handle(
    payload: unknown,
    webhookSecret: string | undefined,
  ): Promise<EvolutionWebhookResult | EvolutionWebhookResult[]> {
    this.evolutionGateway.validateWebhookSecret(webhookSecret);

    if (!this.isRecord(payload)) {
      throw new BadRequestException('Evento Evolution inválido');
    }

    const event = this.normalizeEvent(payload.event);

    if (event !== 'MESSAGES_UPSERT') {
      return {
        received: true,
        processed: false,
        reason: 'EVENT_IGNORED',
      };
    }

    const instanceName =
      typeof payload.instance === 'string' ? payload.instance.trim() : '';

    if (instanceName !== this.evolutionGateway.getInstanceName()) {
      return {
        received: true,
        processed: false,
        reason: 'INSTANCE_MISMATCH',
      };
    }

    const entries = Array.isArray(payload.data) ? payload.data : [payload.data];

    if (entries.length === 0) {
      throw new BadRequestException('Evento Evolution sem mensagens');
    }

    // Admission chains are local to this batch; different users stay parallel.
    // The database counter coordinates concurrent batches and API replicas.
    const identities = await Promise.all(
      entries.map((entry) => this.orderingIdentity(instanceName, entry)),
    );
    const chains = new Map<string, Promise<EvolutionWebhookResult>>();
    const results = await Promise.all(
      entries.map((entry, index) => {
        const userId = identities[index];
        const key = userId ?? `unsequenced:${index}`;
        const previous = chains.get(key) ?? Promise.resolve();
        const admitted = previous.then(() =>
          this.enqueueEntry(instanceName, entry, userId),
        );
        chains.set(key, admitted);
        return admitted;
      }),
    );

    return results.length === 1 ? results[0] : results;
  }

  async processQueuedEntry(
    instanceName: string,
    entry: unknown,
  ): Promise<EvolutionWebhookResult> {
    const record = this.asRecord(entry);
    const key = this.asRecord(record?.key);
    const externalMessageId = this.optionalString(key?.id);
    const receipt = externalMessageId
      ? await this.prisma.evolutionInboundEvent.findUnique({
          where: {
            instanceName_externalMessageId: { instanceName, externalMessageId },
          },
          select: { orderingUserId: true },
        })
      : null;
    return this.processEntry(
      instanceName,
      entry,
      receipt?.orderingUserId ?? undefined,
    );
  }

  async processQueuedEvent(eventId: string): Promise<EvolutionWebhookResult> {
    const event = await this.prisma.evolutionInboundEvent.findUnique({
      where: {
        id: eventId,
      },
    });

    if (!event) {
      throw new BadRequestException('Evento Evolution persistido não existe');
    }

    if (event.status === WebhookStatus.PROCESSED) {
      const hasConsumer =
        event.admissionSequence && !event.turnProcessedAt
          ? await this.prisma.outboxEvent.findFirst({
              where: {
                eventType: INTERNAL_EVENT.COACH_ONBOARDING_TEXT_RECEIVED,
                aggregateId: {
                  in: (
                    await this.prisma.message.findMany({
                      where: {
                        instanceName: event.instanceName,
                        externalMessageId: event.externalMessageId,
                        conversation: {
                          userId: event.orderingUserId ?? undefined,
                        },
                      },
                      select: { id: true },
                    })
                  ).map((message) => message.id),
                },
              },
              select: { id: true },
            })
          : true;
      // Repair only an unconsumed sequenced admission without a durable
      // consumer. Ordinary historical duplicates and consumed turns stay inert.
      if (hasConsumer)
        return {
          received: true,
          processed: true,
          duplicated: true,
        };
    }

    await this.prisma.evolutionInboundEvent.update({
      where: {
        id: event.id,
      },
      data: {
        status: WebhookStatus.PROCESSING,
        attempts: {
          increment: 1,
        },
        claimedAt: new Date(),
        lastError: null,
      },
    });

    try {
      const result = await this.processEntry(
        event.instanceName,
        event.payload,
        event.orderingUserId ?? undefined,
      );
      if (event.admissionSequence && !result.processed)
        throw new ServiceUnavailableException(
          `ORDERED_INGRESS_NOT_MATERIALIZED:${result.reason ?? 'UNKNOWN'}`,
        );

      await this.prisma.evolutionInboundEvent.update({
        where: {
          id: event.id,
        },
        data: {
          status: WebhookStatus.PROCESSED,
          processedAt: new Date(),
          leaseExpiresAt: null,
          lastError: null,
        },
      });

      return result;
    } catch (error: unknown) {
      await this.prisma.evolutionInboundEvent.update({
        where: {
          id: event.id,
        },
        data: {
          status: WebhookStatus.FAILED,
          leaseExpiresAt: null,
          lastError: this.safeError(error),
        },
      });
      throw error;
    }
  }

  private async orderingIdentity(
    instanceName: string,
    entry: unknown,
  ): Promise<string | undefined> {
    if (!ingressOrderingRequired()) return undefined;
    const parsed = this.parseInboundMessage(instanceName, entry);
    if (
      !parsed ||
      parsed.fromMe ||
      parsed.remoteJid.endsWith('@g.us') ||
      parsed.messageType !== 'TEXT'
    )
      return undefined;
    const conversation = await this.conversationsService.findActiveByRemoteJid(
      parsed.remoteJid,
    );
    const phone = phoneFromRemoteJid(parsed.remoteJid);
    const user =
      conversation?.user ??
      (phone ? await this.usersService.findByWhatsAppPhone(phone) : null);
    return user?.id;
  }

  private async enqueueEntry(
    instanceName: string,
    entry: unknown,
    orderingUserId?: string,
  ): Promise<EvolutionWebhookResult> {
    if (!this.isRecord(entry) || !this.isRecord(entry.key)) {
      throw new BadRequestException('Mensagem Evolution inválida');
    }

    const externalMessageId =
      typeof entry.key.id === 'string' ? entry.key.id.trim() : '';

    if (!externalMessageId) {
      throw new BadRequestException('Mensagem Evolution sem identificador');
    }

    return this.prisma.$transaction(async (transaction) => {
      const existing = await transaction.evolutionInboundEvent.findUnique({
        where: {
          instanceName_externalMessageId: {
            instanceName,
            externalMessageId,
          },
        },
      });
      const admitted = orderingUserId
        ? await admitOrderedText(transaction, orderingUserId, {
            instanceName,
            externalMessageId,
            payload: entry as Prisma.InputJsonValue,
          })
        : null;
      const event =
        admitted?.event ??
        (await transaction.evolutionInboundEvent.upsert({
          where: {
            instanceName_externalMessageId: {
              instanceName,
              externalMessageId,
            },
          },
          update: {},
          create: {
            instanceName,
            externalMessageId,
            payload: entry as Prisma.InputJsonValue,
          },
        }));

      await this.eventBus.publish(
        {
          eventType: INTERNAL_EVENT.WHATSAPP_MESSAGE_RECEIVED,
          aggregateType: 'EVOLUTION_INBOUND_EVENT',
          aggregateId: event.id,
          payload: {
            evolutionInboundEventId: event.id,
          },
        },
        transaction,
      );

      return {
        received: true,
        processed: false,
        duplicated: admitted?.duplicated ?? existing !== null,
        reason: 'QUEUED',
      };
    });
  }

  private async processEntry(
    instanceName: string,
    entry: unknown,
    admittedUserId?: string,
  ): Promise<EvolutionWebhookResult> {
    const inboundMessage = this.parseInboundMessage(instanceName, entry);
    const entryRecord = this.asRecord(entry);
    const keyRecord = this.asRecord(entryRecord?.key);
    const remoteJidAlt =
      this.optionalString(entryRecord?.remoteJidAlt) ??
      this.optionalString(keyRecord?.remoteJidAlt);
    const participant =
      this.optionalString(entryRecord?.participant) ??
      this.optionalString(keyRecord?.participant);
    const addressingMode =
      this.optionalString(entryRecord?.addressingMode) ??
      this.optionalString(keyRecord?.addressingMode);

    this.logger.log(
      `Evolution inbound parsed: ${JSON.stringify({
        remoteJid: inboundMessage?.remoteJid,
        remoteJidAlt,
        participant,
        addressingMode,
        externalMessageId: inboundMessage?.externalMessageId,
      })}`,
    );

    if (!inboundMessage) {
      const unsupported = this.parseUnsupportedMessage(instanceName, entry);
      if (unsupported) return this.answerUnsupportedMessage(unsupported);
    }

    if (
      !inboundMessage ||
      inboundMessage.fromMe ||
      inboundMessage.remoteJid.endsWith('@g.us')
    ) {
      return {
        received: true,
        processed: false,
        reason: 'MESSAGE_IGNORED',
      };
    }

    const conversationByRemoteJid =
      await this.conversationsService.findActiveByRemoteJid(
        inboundMessage.remoteJid,
      );
    const phoneNumber = phoneFromRemoteJid(inboundMessage.remoteJid);
    this.logger.log(
      `Evolution inbound phoneFromRemoteJid: ${JSON.stringify({
        phoneNumber,
        foundByRemoteJid: conversationByRemoteJid !== null,
      })}`,
    );

    if (!conversationByRemoteJid && !phoneNumber) {
      if (admittedUserId)
        throw new ServiceUnavailableException(
          'ORDERED_INGRESS_IDENTITY_UNAVAILABLE: original conversation link unavailable',
        );
      return {
        received: true,
        processed: false,
        reason: 'MESSAGE_IGNORED',
      };
    }

    this.logger.log(
      `Evolution inbound findByWhatsAppPhone before query: ${JSON.stringify({
        phoneNumber,
      })}`,
    );
    const user =
      conversationByRemoteJid?.user ??
      (phoneNumber
        ? await this.usersService.findByWhatsAppPhone(phoneNumber)
        : null);
    this.logger.log(
      `Evolution inbound findByWhatsAppPhone result: ${JSON.stringify({
        found: user !== null,
        userId: user?.id,
        phone: user?.phone,
        phoneE164: user?.phoneE164,
      })}`,
    );

    if (!user) {
      if (admittedUserId)
        throw new ServiceUnavailableException(
          'ORDERED_INGRESS_IDENTITY_UNAVAILABLE: retry original admission',
        );
      return {
        received: true,
        processed: false,
        reason: 'USER_NOT_FOUND',
      };
    }
    if (admittedUserId && admittedUserId !== user.id)
      throw new ServiceUnavailableException(
        'Ingress owner changed; operational review required',
      );

    if (!conversationByRemoteJid) {
      await this.conversationsService.linkRemoteJid(
        user.id,
        inboundMessage.remoteJid,
      );
    }

    const inboundPhoneNumber =
      conversationByRemoteJid?.phoneNumber ?? phoneNumber;

    if (!inboundPhoneNumber) {
      return {
        received: true,
        processed: false,
        reason: 'MESSAGE_IGNORED',
      };
    }

    const subscription =
      await this.subscriptionsService.getMessagingSubscription(user.id);
    this.logger.log(
      `Evolution inbound messaging subscription result: ${JSON.stringify({
        found: subscription !== null,
        subscriptionId: subscription?.id,
        status: subscription?.status,
      })}`,
    );
    this.logger.log('Evolution inbound: Chamando createInbound');
    const persisted = await this.messagesService.createInbound({
      userId: user.id,
      subscriptionId: subscription?.id,
      phoneNumber: inboundPhoneNumber,
      instanceName: inboundMessage.instanceName,
      externalMessageId: inboundMessage.externalMessageId,
      type: MessageType[inboundMessage.messageType],
      content: inboundMessage.content,
      replyToExternalMessageId: inboundMessage.replyToExternalMessageId,
      remoteJid: inboundMessage.remoteJid,
      timestamp: inboundMessage.messageTimestamp,
      mediaUrl: inboundMessage.mediaUrl,
      mimeType: inboundMessage.mimeType,
      fileSize: inboundMessage.fileSize,
    });
    this.logger.log(
      `Evolution inbound createInbound result: ${JSON.stringify({
        messageId: persisted.message.id,
      })}`,
    );
    let mediaFile: Awaited<
      ReturnType<EvolutionWebhookService['storeMediaIfPresent']>
    >;
    try {
      mediaFile = await this.storeMediaIfPresent(
        user.id,
        persisted.message.conversationId,
        persisted.message.id,
        inboundMessage,
      );
    } catch (error: unknown) {
      if (
        inboundMessage.messageType !== 'AUDIO' ||
        !(
          error instanceof BadRequestException ||
          error instanceof PayloadTooLargeException
        )
      )
        throw error;
      // Permanent intake failures get a bounded clarification through the audio
      // consumer; transient download failures retain the existing outbox retry.
      await this.eventBus.publish({
        eventType: INTERNAL_EVENT.MEDIA_RECEIVED,
        aggregateType: 'MESSAGE',
        aggregateId: persisted.message.id,
        payload: {
          userId: user.id,
          messageId: persisted.message.id,
          mediaType: MediaType.AUDIO,
          audioIntakeError: 'AUDIO_MEDIA_INVALID',
        },
      });
      return {
        received: true,
        processed: true,
        messageId: persisted.message.id,
        userId: user.id,
      };
    }

    if (mediaFile) {
      await this.eventBus.publish({
        eventType: INTERNAL_EVENT.MEDIA_RECEIVED,
        aggregateType: 'MEDIA_FILE',
        aggregateId: mediaFile.mediaFile.id,
        payload: {
          mediaFileId: mediaFile.mediaFile.id,
          messageId: persisted.message.id,
          mediaType: mediaFile.mediaFile.mediaType,
          userId: user.id,
        },
      });
    }

    if (MessageType[inboundMessage.messageType] === MessageType.TEXT) {
      await this.eventBus.publish({
        eventType: INTERNAL_EVENT.COACH_ONBOARDING_TEXT_RECEIVED,
        aggregateType: 'MESSAGE',
        aggregateId: persisted.message.id,
        payload: {
          userId: user.id,
          messageId: persisted.message.id,
        },
      });
    }

    await this.eventBus.publish({
      eventType: INTERNAL_EVENT.USER_CONTEXT_REFRESH_REQUESTED,
      aggregateType: 'MESSAGE',
      aggregateId: persisted.message.id,
      payload: {
        userId: user.id,
        messageId: persisted.message.id,
      },
    });

    return {
      received: true,
      processed: true,
      duplicated: persisted.duplicated,
      messageId: persisted.message.id,
      mediaFileId: mediaFile?.mediaFile.id,
      userId: user.id,
      subscriptionStatus: this.toTrackableStatus(subscription?.status),
    };
  }

  private parseInboundMessage(
    instanceName: string,
    entry: unknown,
  ): EvolutionInboundMessage | null {
    if (!this.isRecord(entry) || !this.isRecord(entry.key)) {
      throw new BadRequestException('Mensagem Evolution inválida');
    }

    const remoteJid =
      typeof entry.key.remoteJid === 'string' ? entry.key.remoteJid.trim() : '';
    const externalMessageId =
      typeof entry.key.id === 'string' ? entry.key.id.trim() : '';

    if (!remoteJid || !externalMessageId) {
      throw new BadRequestException(
        'Mensagem Evolution sem identificadores obrigatórios',
      );
    }

    const rootMessage = this.asRecord(entry.message);
    const rootBase64 = this.optionalString(rootMessage?.base64);
    const message = this.unwrapMessage(entry.message);

    if (!message) {
      return null;
    }

    const parsedContent = this.parseMessageContent(message, rootBase64);

    if (!parsedContent) {
      return null;
    }

    return {
      instanceName,
      externalMessageId,
      remoteJid,
      fromMe: entry.key.fromMe === true,
      messageTimestamp: this.parseTimestamp(entry.messageTimestamp),
      replyToExternalMessageId: this.replyToExternalMessageId(entry),
      ...parsedContent,
    };
  }

  /** A user message of a type we cannot process yet (sticker, location, ...), never fromMe or group. */
  private parseUnsupportedMessage(
    instanceName: string,
    entry: unknown,
  ): {
    instanceName: string;
    remoteJid: string;
    externalMessageId: string;
    kind: UnsupportedMessageKind;
  } | null {
    const record = this.asRecord(entry);
    const key = this.asRecord(record?.key);
    const remoteJid = this.optionalString(key?.remoteJid);
    const externalMessageId = this.optionalString(key?.id);
    const message = this.unwrapMessage(record?.message);
    if (
      !remoteJid ||
      !externalMessageId ||
      key?.fromMe === true ||
      remoteJid.endsWith('@g.us') ||
      !message
    )
      return null;
    const kind = unsupportedMessageKind(message);
    return kind ? { instanceName, remoteJid, externalMessageId, kind } : null;
  }

  /** Answers once with a fixed text instead of dropping the message in silence.
   * Creates no Message, AI job, usage or provider call; delivery goes through the
   * automation queue like the audio-unavailable notice. */
  private async answerUnsupportedMessage(input: {
    instanceName: string;
    remoteJid: string;
    externalMessageId: string;
    kind: UnsupportedMessageKind;
  }): Promise<EvolutionWebhookResult> {
    const conversation = await this.conversationsService.findActiveByRemoteJid(
      input.remoteJid,
    );
    const phoneNumber = phoneFromRemoteJid(input.remoteJid);
    const user =
      conversation?.user ??
      (phoneNumber
        ? await this.usersService.findByWhatsAppPhone(phoneNumber)
        : null);
    this.logger.log(
      `Evolution inbound unsupported message: ${JSON.stringify({
        kind: input.kind,
        externalMessageId: input.externalMessageId,
        userId: user?.id,
      })}`,
    );
    if (!user)
      return { received: true, processed: false, reason: 'USER_NOT_FOUND' };
    const ignored = {
      received: true as const,
      processed: false,
      reason: 'UNSUPPORTED_MESSAGE_TYPE' as const,
    };
    if (!unsupportedMessageNeedsReply(input.kind)) return ignored;
    const conversationId =
      conversation?.id ??
      (
        await this.prisma.conversation.findFirst({
          where: { userId: user.id, status: 'ACTIVE' },
          select: { id: true },
        })
      )?.id;
    if (!conversationId) return ignored;
    await this.prisma.$transaction(async (transaction) => {
      await transaction.$queryRaw`
        WITH advisory_lock AS (
          SELECT pg_advisory_xact_lock(hashtext(${`unsupported-message:${conversationId}`}))
        )
        SELECT true AS "locked"
        FROM advisory_lock
      `;
      const existing = await transaction.scheduledMessage.findFirst({
        where: {
          userId: user.id,
          conversationId,
          context: { path: ['source'], equals: UNSUPPORTED_MESSAGE_SOURCE },
          OR: [
            {
              context: {
                path: ['unsupportedExternalMessageId'],
                equals: input.externalMessageId,
              },
            },
            {
              createdAt: {
                gte: new Date(Date.now() - UNSUPPORTED_MESSAGE_COOLDOWN_MS),
              },
            },
          ],
        },
        select: { id: true },
      });
      if (existing) return;
      // B4: requested replies never depend on DAILY_COACH.
      const rule = await requestedDeliveryRule(transaction);
      if (!rule)
        throw new Error('Unsupported message automation unavailable');
      await transaction.userAutomationPreference.upsert({
        where: { userId: user.id },
        update: {},
        create: { userId: user.id },
      });
      const scheduled = await transaction.scheduledMessage.create({
        data: {
          userId: user.id,
          conversationId,
          automationRuleId: rule.id,
          scheduledFor: new Date(),
          content: UNSUPPORTED_MESSAGE_REPLY,
          context: {
            source: UNSUPPORTED_MESSAGE_SOURCE,
            unsupportedKind: input.kind,
            unsupportedInstanceName: input.instanceName,
            unsupportedExternalMessageId: input.externalMessageId,
          },
        },
      });
      await this.eventBus.publish(
        {
          eventType: INTERNAL_EVENT.AUTOMATION_TRIGGERED,
          aggregateType: 'SCHEDULED_MESSAGE',
          aggregateId: scheduled.id,
          payload: {
            scheduledMessageId: scheduled.id,
            userId: user.id,
            automationRuleId: rule.id,
          },
        },
        transaction,
      );
    });
    return ignored;
  }

  private replyToExternalMessageId(
    entry: Record<string, unknown>,
  ): string | undefined {
    const candidates: (Record<string, unknown> | undefined)[] = [entry];
    let message = this.asRecord(entry.message);
    for (let depth = 0; message && depth <= 4; depth += 1) {
      candidates.push(
        message,
        this.asRecord(message.extendedTextMessage),
        this.asRecord(message.imageMessage),
        this.asRecord(message.audioMessage),
        this.asRecord(message.documentMessage),
      );
      const wrapper =
        this.asRecord(message.ephemeralMessage) ??
        this.asRecord(message.viewOnceMessage) ??
        this.asRecord(message.viewOnceMessageV2) ??
        this.asRecord(message.documentWithCaptionMessage);
      candidates.push(wrapper);
      message = this.asRecord(wrapper?.message);
    }
    const ids = new Set<string>();
    for (const candidate of candidates) {
      const context = this.asRecord(candidate?.contextInfo);
      const stanzaId = this.optionalString(context?.stanzaId);
      if (stanzaId) ids.add(stanzaId);
    }
    return ids.size === 1 ? [...ids][0] : undefined;
  }

  private parseMessageContent(
    message: Record<string, unknown>,
    rootBase64?: string,
  ): Pick<
    EvolutionInboundMessage,
    | 'messageType'
    | 'content'
    | 'mediaUrl'
    | 'mimeType'
    | 'fileSize'
    | 'mediaBase64'
    | 'originalFileName'
  > | null {
    if (typeof message.conversation === 'string') {
      return {
        messageType: 'TEXT',
        content: this.requireContent(message.conversation, 'Mensagem'),
      };
    }

    const extendedText = this.asRecord(message.extendedTextMessage);

    if (extendedText && typeof extendedText.text === 'string') {
      return {
        messageType: 'TEXT',
        content: this.requireContent(extendedText.text, 'Mensagem'),
      };
    }

    const image = this.asRecord(message.imageMessage);

    if (image) {
      return this.parseMedia('IMAGE', image, '[Imagem]', rootBase64);
    }

    const audio = this.asRecord(message.audioMessage);

    if (audio) {
      return this.parseMedia('AUDIO', audio, '[Áudio]', rootBase64);
    }

    const document = this.asRecord(message.documentMessage);

    if (document) {
      const fallback =
        typeof document.fileName === 'string' && document.fileName.trim()
          ? `[Documento] ${document.fileName.trim()}`
          : '[Documento]';
      return this.parseMedia('DOCUMENT', document, fallback, rootBase64);
    }

    return null;
  }

  private parseMedia(
    messageType: 'IMAGE' | 'AUDIO' | 'DOCUMENT',
    media: Record<string, unknown>,
    fallbackContent: string,
    rootBase64?: string,
  ): Pick<
    EvolutionInboundMessage,
    | 'messageType'
    | 'content'
    | 'mediaUrl'
    | 'mimeType'
    | 'fileSize'
    | 'mediaBase64'
    | 'originalFileName'
  > {
    const caption =
      typeof media.caption === 'string' && media.caption.trim()
        ? media.caption.trim()
        : fallbackContent;
    const mediaUrl =
      typeof media.url === 'string' && media.url.trim()
        ? media.url.trim()
        : undefined;
    const mimeType =
      typeof media.mimetype === 'string' && media.mimetype.trim()
        ? media.mimetype.trim()
        : undefined;
    const nestedBase64 =
      typeof media.base64 === 'string' && media.base64.trim()
        ? media.base64.trim()
        : undefined;
    const mediaBase64 = nestedBase64 ?? rootBase64;
    const originalFileName =
      typeof media.fileName === 'string' && media.fileName.trim()
        ? media.fileName.trim()
        : undefined;

    return {
      messageType,
      content: caption.slice(0, 10_000),
      mediaUrl,
      mediaBase64,
      mimeType,
      fileSize: this.parseFileSize(media.fileLength),
      originalFileName,
    };
  }

  private async storeMediaIfPresent(
    userId: string,
    conversationId: string,
    messageId: string,
    inboundMessage: EvolutionInboundMessage,
  ) {
    if (inboundMessage.messageType === 'TEXT') {
      return null;
    }

    const mediaType: Record<
      Exclude<EvolutionInboundMessage['messageType'], 'TEXT'>,
      MediaType
    > = {
      IMAGE: MediaType.IMAGE,
      AUDIO: MediaType.AUDIO,
      DOCUMENT: MediaType.DOCUMENT,
    };

    if (inboundMessage.messageType === 'AUDIO') {
      if (inboundMessage.fileSize === 0)
        throw new BadRequestException('AUDIO_DOWNLOAD_EMPTY');
      // A WhatsApp CDN URL may point to encrypted .enc bytes. Evolution owns
      // decryption; raw CDN bytes must never be treated as an audio file.
      const existing = await this.prisma.mediaFile.findUnique({
        where: { messageId },
      });
      if (existing) {
        if (
          existing.userId !== userId ||
          existing.conversationId !== conversationId ||
          existing.mediaType !== MediaType.AUDIO
        )
          throw new BadRequestException('Audio media ownership mismatch');
        return { mediaFile: existing, deduplicated: true };
      }
      if (!inboundMessage.mediaBase64) {
        const decoded = await this.evolutionGateway.getAudioBase64({
          instanceName: inboundMessage.instanceName,
          externalMessageId: inboundMessage.externalMessageId,
          remoteJid: inboundMessage.remoteJid,
        });
        inboundMessage = {
          ...inboundMessage,
          mediaBase64: decoded.base64,
          mimeType: decoded.mimeType ?? inboundMessage.mimeType,
        };
      }
    }

    return this.mediaService.storeRemoteMedia({
      userId,
      conversationId,
      messageId,
      mediaType: mediaType[inboundMessage.messageType],
      sourceUrl: inboundMessage.mediaUrl,
      base64Data: inboundMessage.mediaBase64,
      originalFileName: inboundMessage.originalFileName,
      declaredMimeType: inboundMessage.mimeType,
      declaredFileSize: inboundMessage.fileSize,
    });
  }

  private unwrapMessage(value: unknown): Record<string, unknown> | null {
    let message = this.asRecord(value);

    for (let depth = 0; message && depth < 4; depth += 1) {
      const wrapper =
        this.asRecord(message.ephemeralMessage) ??
        this.asRecord(message.viewOnceMessage) ??
        this.asRecord(message.viewOnceMessageV2) ??
        this.asRecord(message.documentWithCaptionMessage);
      const nestedMessage = wrapper
        ? this.asRecord(wrapper.message)
        : undefined;

      if (!nestedMessage) {
        return message;
      }

      message = nestedMessage;
    }

    return message ?? null;
  }

  private parseTimestamp(value: unknown): Date {
    const numericValue =
      typeof value === 'number'
        ? value
        : typeof value === 'string'
          ? Number(value)
          : Number.NaN;

    if (!Number.isFinite(numericValue) || numericValue <= 0) {
      return new Date();
    }

    const milliseconds =
      numericValue < 10_000_000_000 ? numericValue * 1_000 : numericValue;
    const timestamp = new Date(milliseconds);

    return Number.isNaN(timestamp.getTime()) ? new Date() : timestamp;
  }

  private parseFileSize(value: unknown): number | undefined {
    const parsedValue =
      typeof value === 'number'
        ? value
        : typeof value === 'string'
          ? Number(value)
          : Number.NaN;

    if (
      !Number.isInteger(parsedValue) ||
      parsedValue < 0 ||
      parsedValue > 2_147_483_647
    ) {
      return undefined;
    }

    return parsedValue;
  }

  private requireContent(value: string, label: string): string {
    const content = value.trim();

    if (!content) {
      throw new BadRequestException(`${label} Evolution vazia`);
    }

    return content.slice(0, 10_000);
  }

  private normalizeEvent(value: unknown): string {
    return typeof value === 'string'
      ? value.trim().toUpperCase().replace(/[.-]/g, '_')
      : '';
  }

  private toTrackableStatus(
    status: SubscriptionStatus | undefined,
  ): 'ACTIVE' | 'PAST_DUE' | 'EXPIRED' | undefined {
    if (
      status === SubscriptionStatus.ACTIVE ||
      status === SubscriptionStatus.PAST_DUE ||
      status === SubscriptionStatus.EXPIRED
    ) {
      return status;
    }

    return undefined;
  }

  private asRecord(value: unknown): Record<string, unknown> | undefined {
    return this.isRecord(value) ? value : undefined;
  }

  private optionalString(value: unknown): string | undefined {
    return typeof value === 'string' && value.trim() ? value.trim() : undefined;
  }

  private isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
  }

  private safeError(error: unknown): string {
    if (error instanceof Error && error.message.trim()) {
      return error.message.trim().slice(0, 2_000);
    }

    return 'Falha não identificada no processamento Evolution';
  }
}
