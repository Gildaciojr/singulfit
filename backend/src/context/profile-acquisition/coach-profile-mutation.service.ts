import { createHash } from 'crypto';
import { Injectable, Optional } from '@nestjs/common';
import { ProfileAcquisitionAuthorizationService } from './profile-acquisition-authorization.service';
import {
  CoachProfileAcquisitionField,
  CoachProfileConfirmationState,
  CoachProfileValueSource,
  CoachProfileValueStatus,
  CoachProfileValueType,
  Prisma,
} from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { CoachProfileFieldRegistryService } from './coach-profile-field-registry.service';
import { ProfileAcquisitionOperationalConfigService } from './profile-acquisition-operational-config.service';
import {
  CoachProfileMutationCommand,
  PROFILE_ACQUISITION_MODE,
  ProfilePendingConfirmationCommand,
  ProfileMutationReason,
  ProfileMutationResult,
  RecognizedProfileAnswer,
  RecognizedProfileValue,
} from './profile-acquisition.contract';

export interface ProfileMutationCommandFactoryInput {
  readonly userId: string;
  readonly answer: RecognizedProfileAnswer;
  readonly source: CoachProfileValueSource;
  readonly referenceDate: string;
  readonly sourceOperationKey: string;
  readonly reason: ProfileMutationReason;
}

interface SerializedValue {
  readonly textValue: string | null;
  readonly integerValue: number | null;
  readonly booleanValue: boolean | null;
  readonly textListValue: Prisma.InputJsonValue | typeof Prisma.DbNull;
  readonly fingerprint: string | null;
}

const EMPTY_SERIALIZED: SerializedValue = Object.freeze({
  textValue: null,
  integerValue: null,
  booleanValue: null,
  textListValue: Prisma.DbNull,
  fingerprint: null,
});

@Injectable()
export class CoachProfileMutationCommandFactoryService {
  constructor(private readonly registry: CoachProfileFieldRegistryService) {}

  create(
    input: ProfileMutationCommandFactoryInput,
  ): CoachProfileMutationCommand | null {
    const definition = this.registry.get(input.answer.field);
    const referenceDate = new Date(input.referenceDate);
    if (Number.isNaN(referenceDate.getTime())) return null;

    if (input.answer.disposition === 'DECLINED') {
      return this.noValue(input, CoachProfileValueStatus.DECLINED);
    }
    if (
      input.answer.disposition === 'DEFERRED' ||
      input.answer.disposition === 'UNKNOWN'
    ) {
      return this.noValue(input, CoachProfileValueStatus.DEFERRED);
    }
    if (
      input.answer.disposition !== 'RECOGNIZED' ||
      input.answer.value === undefined
    ) {
      return null;
    }

    const confirmation = input.answer.confirmationRequired
      ? CoachProfileConfirmationState.PENDING
      : CoachProfileConfirmationState.CONFIRMED;
    return Object.freeze({
      action: 'SET',
      userId: input.userId,
      field: input.answer.field,
      value: this.freezeValue(input.answer.value),
      source: input.source,
      confirmation,
      status: input.answer.confirmationRequired
        ? CoachProfileValueStatus.ANSWERED_UNCONFIRMED
        : CoachProfileValueStatus.CONFIRMED,
      referenceDate: referenceDate.toISOString(),
      operationKey: this.operationKey(
        input,
        this.fingerprint(input.answer.field, input.answer.value),
        definition.definitionVersion,
      ),
      reason: input.reason,
      definitionVersion: definition.definitionVersion,
    });
  }

  private noValue(
    input: ProfileMutationCommandFactoryInput,
    status:
      | typeof CoachProfileValueStatus.DECLINED
      | typeof CoachProfileValueStatus.DEFERRED,
  ): CoachProfileMutationCommand {
    const definition = this.registry.get(input.answer.field);
    return Object.freeze({
      action: 'NO_VALUE',
      userId: input.userId,
      field: input.answer.field,
      source: input.source,
      confirmation: CoachProfileConfirmationState.NOT_REQUIRED,
      status,
      referenceDate: new Date(input.referenceDate).toISOString(),
      operationKey: this.operationKey(
        input,
        status,
        definition.definitionVersion,
      ),
      reason: input.reason,
      definitionVersion: definition.definitionVersion,
    });
  }

  private operationKey(
    input: ProfileMutationCommandFactoryInput,
    valueFingerprint: string,
    definitionVersion: number,
  ): string {
    const digest = createHash('sha256')
      .update(
        [
          input.userId,
          input.answer.field,
          input.sourceOperationKey,
          valueFingerprint,
          String(definitionVersion),
        ].join(':'),
      )
      .digest('hex');
    return 'profile-acquisition:' + digest;
  }

  private fingerprint(
    field: CoachProfileAcquisitionField,
    value: RecognizedProfileValue,
  ): string {
    const normalized = Array.isArray(value)
      ? this.normalizedList(field, value)
      : value;
    return createHash('sha256')
      .update(JSON.stringify(normalized))
      .digest('hex');
  }

  private normalizedList(
    field: CoachProfileAcquisitionField,
    value: readonly string[],
  ): readonly string[] {
    const unique = new Set(value);
    if (field === CoachProfileAcquisitionField.AVAILABLE_TRAINING_DAYS) {
      return this.registry
        .get(field)
        .allowedOptions.filter((option) => unique.has(option));
    }
    return [...unique].sort();
  }

  private freezeValue(value: RecognizedProfileValue): RecognizedProfileValue {
    return Array.isArray(value) ? Object.freeze([...value]) : value;
  }
}

@Injectable()
export class CoachProfileMutationService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly registry: CoachProfileFieldRegistryService,
    private readonly operationalConfig: ProfileAcquisitionOperationalConfigService,
    @Optional()
    private readonly authorization?: ProfileAcquisitionAuthorizationService,
  ) {}

  private async acquisitionEnabled(userId: string): Promise<boolean> {
    const mode = this.operationalConfig.get().mode;
    return (
      (mode === PROFILE_ACQUISITION_MODE.INTERNAL &&
        (!this.authorization ||
          (await this.authorization.isAllowed(userId)))) ||
      (mode === PROFILE_ACQUISITION_MODE.PRODUCTIVE &&
        !!(await this.authorization?.isAllowed(userId)))
    );
  }

  async execute(
    command: CoachProfileMutationCommand,
  ): Promise<ProfileMutationResult> {
    if (!(await this.acquisitionEnabled(command.userId))) {
      return this.result(
        'REJECTED',
        command.field,
        null,
        null,
        'ACQUISITION_DISABLED',
      );
    }
    const definition = this.registry.get(command.field);
    const referenceDate = new Date(command.referenceDate);
    if (
      Number.isNaN(referenceDate.getTime()) ||
      command.definitionVersion !== definition.definitionVersion ||
      !command.userId.trim() ||
      !command.operationKey.trim()
    ) {
      return this.result(
        'REJECTED',
        command.field,
        null,
        null,
        'INVALID_COMMAND',
      );
    }
    const initialSerialized =
      command.action === 'SET'
        ? this.serialize(
            command.field,
            command.value,
            definition.valueType,
            definition.allowedOptions,
            definition.minimum,
            definition.maximum,
          )
        : EMPTY_SERIALIZED;
    if (!initialSerialized) {
      return this.result(
        'REJECTED',
        command.field,
        null,
        null,
        'UNSUPPORTED_FIELD_VALUE',
      );
    }

    try {
      return await this.prisma.$transaction(async (transaction) => {
        let serialized: SerializedValue = initialSerialized;
        const foodPreference =
          command.field ===
            CoachProfileAcquisitionField.DECLARED_FOOD_PREFERENCES ||
          command.field ===
            CoachProfileAcquisitionField.DECLARED_FOOD_REJECTIONS;
        const lockKey =
          'profile-acquisition:' +
          command.userId +
          ':' +
          (foodPreference ? 'food-preferences' : command.field);
        await transaction.$queryRaw`
          WITH advisory_lock AS (
            SELECT pg_advisory_xact_lock(hashtext(${lockKey}))
          )
          SELECT true AS "locked"
          FROM advisory_lock
        `;
        const duplicate = await transaction.coachProfileFieldValue.findUnique({
          where: { operationKey: command.operationKey },
        });
        if (duplicate) {
          if (
            foodPreference &&
            ((duplicate.userId !== undefined &&
              duplicate.userId !== command.userId) ||
              (duplicate.field !== undefined &&
                duplicate.field !== command.field))
          )
            return this.result(
              'REJECTED',
              command.field,
              null,
              null,
              'OWNERSHIP_MISMATCH',
            );
          return this.result(
            'DUPLICATE',
            command.field,
            duplicate.id,
            duplicate.valueFingerprint,
            'DUPLICATE_OPERATION',
          );
        }
        if (
          foodPreference &&
          command.action === 'SET' &&
          Array.isArray(command.value)
        ) {
          const oppositeField =
            command.field ===
            CoachProfileAcquisitionField.DECLARED_FOOD_REJECTIONS
              ? CoachProfileAcquisitionField.DECLARED_FOOD_PREFERENCES
              : CoachProfileAcquisitionField.DECLARED_FOOD_REJECTIONS;
          const opposite = await transaction.coachProfileFieldValue.findFirst({
            where: {
              userId: command.userId,
              field: oppositeField,
              isActive: true,
            },
            orderBy: [{ referenceDate: 'desc' }, { id: 'desc' }],
          });
          const fold = (value: string) =>
            value
              .normalize('NFD')
              .replace(/\p{Diacritic}/gu, '')
              .trim()
              .toLowerCase();
          if (
            opposite &&
            opposite.userId !== undefined &&
            opposite.userId !== command.userId
          )
            return this.result(
              'REJECTED',
              command.field,
              null,
              null,
              'OWNERSHIP_MISMATCH',
            );
          if (
            opposite?.field === oppositeField &&
            Array.isArray(opposite.textListValue) &&
            opposite.textListValue.some(
              (item) =>
                typeof item === 'string' &&
                command.action === 'SET' &&
                Array.isArray(command.value) &&
                command.value.some((value) => fold(value) === fold(item)),
            )
          )
            return this.result(
              'CONFLICT',
              command.field,
              null,
              null,
              'FOOD_PREFERENCE_REJECTION_CONFLICT',
            );
        }
        const current = await transaction.coachProfileFieldValue.findFirst({
          where: {
            userId: command.userId,
            field: command.field,
            isActive: true,
          },
          orderBy: [{ referenceDate: 'desc' }, { id: 'desc' }],
        });
        if (
          foodPreference &&
          current &&
          ((current.userId !== undefined &&
            current.userId !== command.userId) ||
            (current.field !== undefined && current.field !== command.field))
        )
          return this.result(
            'REJECTED',
            command.field,
            null,
            null,
            'OWNERSHIP_MISMATCH',
          );
        const explicitConflictPolicy =
          definition.confirmationPolicy === 'EXPLICIT_ON_CONFLICT' ||
          definition.updatePolicy === 'EXPLICIT_ON_CONFLICT';
        if (command.action === 'SET') {
          if (
            definition.updatePolicy === 'APPEND_UNIQUE_WITH_HISTORY' &&
            current?.valueType === CoachProfileValueType.TEXT_LIST &&
            Array.isArray(command.value) &&
            Array.isArray(current.textListValue)
          ) {
            const previous = current.textListValue.filter(
              (item): item is string => typeof item === 'string',
            );
            command = {
              ...command,
              value: Object.freeze([
                ...new Set([...previous, ...command.value]),
              ]),
            };
            const merged = this.serialize(
              command.field,
              command.value,
              definition.valueType,
              definition.allowedOptions,
              definition.minimum,
              definition.maximum,
            );
            if (!merged)
              return this.result(
                'REJECTED',
                command.field,
                null,
                null,
                'UNSUPPORTED_FIELD_VALUE',
              );
            serialized = merged;
          }
          if (
            command.source !== CoachProfileValueSource.USER_CONFIRMED &&
            (definition.confirmationPolicy === 'ALWAYS_EXPLICIT' ||
              (explicitConflictPolicy &&
                current?.status === CoachProfileValueStatus.CONFIRMED &&
                current.valueFingerprint !== serialized.fingerprint))
          ) {
            command = {
              ...command,
              confirmation: CoachProfileConfirmationState.PENDING,
              status: CoachProfileValueStatus.ANSWERED_UNCONFIRMED,
            };
          }
        }
        const staleReference =
          command.previousValueFingerprint !== undefined &&
          current?.valueFingerprint !== command.previousValueFingerprint;
        if (staleReference) {
          const created = await transaction.coachProfileFieldValue.create({
            data: this.createData(
              command,
              serialized,
              command.action === 'SET'
                ? CoachProfileValueStatus.CONFLICTED
                : command.status,
              false,
              current?.id,
              referenceDate,
            ),
          });
          await this.audit(
            transaction,
            command,
            created.id,
            'STALE_PREVIOUS_VALUE',
          );
          return this.result(
            'CONFLICT',
            command.field,
            created.id,
            current?.valueFingerprint ?? null,
            'STALE_PREVIOUS_VALUE',
          );
        }
        const conflict =
          command.action === 'SET' &&
          current?.status === CoachProfileValueStatus.CONFIRMED &&
          current.valueFingerprint !== serialized.fingerprint &&
          !explicitConflictPolicy &&
          command.confirmation !== CoachProfileConfirmationState.CONFIRMED;

        if (conflict) {
          const created = await transaction.coachProfileFieldValue.create({
            data: this.createData(
              command,
              serialized,
              CoachProfileValueStatus.CONFLICTED,
              false,
              current.id,
              referenceDate,
            ),
          });
          await this.audit(transaction, command, created.id, 'VALUE_CONFLICT');
          return this.result(
            'CONFLICT',
            command.field,
            created.id,
            current.valueFingerprint,
            'VALUE_CONFLICT',
          );
        }

        if (
          command.action === 'SET' &&
          current?.valueFingerprint === serialized.fingerprint &&
          current.status === command.status
        ) {
          const operation = await transaction.coachProfileFieldValue.create({
            data: this.createData(
              command,
              serialized,
              command.status,
              false,
              current.id,
              referenceDate,
            ),
          });
          await this.audit(
            transaction,
            command,
            operation.id,
            'VALUE_UNCHANGED',
          );
          return this.result(
            current.status === CoachProfileValueStatus.ANSWERED_UNCONFIRMED &&
              current.confirmationState ===
                CoachProfileConfirmationState.PENDING
              ? 'REQUIRES_CONFIRMATION'
              : 'UNCHANGED',
            command.field,
            current.id,
            current.valueFingerprint,
            current.status === CoachProfileValueStatus.ANSWERED_UNCONFIRMED &&
              current.confirmationState ===
                CoachProfileConfirmationState.PENDING
              ? 'CONFIRMATION_REQUIRED'
              : 'VALUE_UNCHANGED',
          );
        }

        const replacesCurrent =
          !current ||
          command.action === 'SET' ||
          command.status === CoachProfileValueStatus.INVALIDATED ||
          command.status === CoachProfileValueStatus.NOT_APPLICABLE;
        if (current && replacesCurrent) {
          await transaction.coachProfileFieldValue.update({
            where: { id: current.id },
            data: { isActive: false, invalidatedAt: referenceDate },
          });
          if (command.status === CoachProfileValueStatus.CONFIRMED) {
            await transaction.coachProfileFieldValue.updateMany({
              where: {
                userId: command.userId,
                field: command.field,
                status: CoachProfileValueStatus.CONFLICTED,
                isActive: false,
              },
              data: {
                status: CoachProfileValueStatus.INVALIDATED,
                invalidatedAt: referenceDate,
              },
            });
          }
        }
        const created = await transaction.coachProfileFieldValue.create({
          data: this.createData(
            command,
            serialized,
            command.status,
            replacesCurrent,
            current?.id,
            referenceDate,
          ),
        });
        await this.updateCanonicalPreferences(transaction, command, serialized);
        await this.resetExperienceOnModalityChange(
          transaction,
          command,
          current,
          serialized,
          referenceDate,
        );
        await this.audit(transaction, command, created.id, 'MUTATION_APPLIED');
        const requiresConfirmation =
          command.status === CoachProfileValueStatus.ANSWERED_UNCONFIRMED;
        return this.result(
          requiresConfirmation
            ? 'REQUIRES_CONFIRMATION'
            : current && replacesCurrent
              ? 'UPDATED'
              : 'CREATED',
          command.field,
          created.id,
          created.valueFingerprint,
          requiresConfirmation ? 'CONFIRMATION_REQUIRED' : 'MUTATION_APPLIED',
        );
      });
    } catch (error: unknown) {
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === 'P2002'
      ) {
        return this.result(
          'DUPLICATE',
          command.field,
          null,
          null,
          'DUPLICATE_OPERATION',
        );
      }
      throw error;
    }
  }

  async resolvePendingConfirmation(
    input: ProfilePendingConfirmationCommand,
  ): Promise<ProfileMutationResult> {
    if (!(await this.acquisitionEnabled(input.userId))) {
      return this.result(
        'REJECTED',
        input.field,
        null,
        null,
        'ACQUISITION_DISABLED',
      );
    }
    const referenceDate = new Date(input.referenceDate);
    if (
      Number.isNaN(referenceDate.getTime()) ||
      !input.userId.trim() ||
      !input.sourceOperationKey.trim()
    ) {
      return this.result(
        'REJECTED',
        input.field,
        null,
        null,
        'INVALID_CONFIRMATION_COMMAND',
      );
    }
    const current = await this.prisma.coachProfileFieldValue.findFirst({
      where: {
        userId: input.userId,
        field: input.field,
        isActive: true,
        status: CoachProfileValueStatus.ANSWERED_UNCONFIRMED,
      },
      orderBy: [{ referenceDate: 'desc' }, { id: 'desc' }],
    });
    if (!current || !current.valueFingerprint) {
      return this.result(
        'REJECTED',
        input.field,
        null,
        null,
        'PENDING_CONFIRMATION_NOT_FOUND',
      );
    }
    const definition = this.registry.get(input.field);
    const operationKey = this.pendingConfirmationOperationKey(
      input,
      current.valueFingerprint,
      definition.definitionVersion,
    );
    if (input.action === 'REJECT') {
      const command: CoachProfileMutationCommand = Object.freeze({
        action: 'NO_VALUE',
        userId: input.userId,
        field: input.field,
        source: CoachProfileValueSource.USER_CONFIRMED,
        confirmation: CoachProfileConfirmationState.CONFIRMED,
        status: CoachProfileValueStatus.INVALIDATED,
        referenceDate: referenceDate.toISOString(),
        operationKey,
        previousValueFingerprint: current.valueFingerprint,
        reason: 'INVALIDATION',
        definitionVersion: definition.definitionVersion,
      });
      return this.execute(command);
    }
    if (input.action === 'CORRECT' && input.replacementValue === undefined) {
      return this.result(
        'REJECTED',
        input.field,
        current.id,
        current.valueFingerprint,
        'INVALID_CONFIRMATION_COMMAND',
      );
    }
    const correctionPending =
      input.action === 'CORRECT' &&
      definition.confirmationPolicy !== 'IMPLICIT_ON_VALID_RESPONSE';
    const value = input.replacementValue ?? this.storedValue(current);
    if (value === undefined) {
      return this.result(
        'REJECTED',
        input.field,
        current.id,
        current.valueFingerprint,
        'PENDING_VALUE_INVALID',
      );
    }
    const command: CoachProfileMutationCommand = Object.freeze({
      action: 'SET',
      userId: input.userId,
      field: input.field,
      value,
      source:
        input.action === 'CORRECT'
          ? CoachProfileValueSource.USER_REPORTED
          : CoachProfileValueSource.USER_CONFIRMED,
      confirmation: correctionPending
        ? CoachProfileConfirmationState.PENDING
        : CoachProfileConfirmationState.CONFIRMED,
      status: correctionPending
        ? CoachProfileValueStatus.ANSWERED_UNCONFIRMED
        : CoachProfileValueStatus.CONFIRMED,
      referenceDate: referenceDate.toISOString(),
      operationKey,
      previousValueFingerprint: current.valueFingerprint,
      reason:
        input.replacementValue === undefined ? 'CONFIRMATION' : 'CORRECTION',
      definitionVersion: definition.definitionVersion,
    });
    return this.execute(command);
  }

  private createData(
    command: CoachProfileMutationCommand,
    serialized: SerializedValue,
    status: CoachProfileValueStatus,
    isActive: boolean,
    previousValueId: string | undefined,
    referenceDate: Date,
  ): Prisma.CoachProfileFieldValueUncheckedCreateInput {
    return {
      userId: command.userId,
      field: command.field,
      valueType: this.registry.get(command.field).valueType,
      textValue: serialized.textValue,
      integerValue: serialized.integerValue,
      booleanValue: serialized.booleanValue,
      textListValue: serialized.textListValue,
      valueFingerprint: serialized.fingerprint,
      status,
      source: command.source,
      confirmationState: command.confirmation,
      definitionVersion: command.definitionVersion,
      referenceDate,
      operationKey: command.operationKey,
      previousValueId,
      isActive,
      confirmedAt:
        command.confirmation === CoachProfileConfirmationState.CONFIRMED
          ? referenceDate
          : null,
      invalidatedAt:
        status === CoachProfileValueStatus.INVALIDATED ? referenceDate : null,
    };
  }

  private storedValue(record: {
    valueType: CoachProfileValueType;
    textValue: string | null;
    integerValue: number | null;
    booleanValue: boolean | null;
    textListValue: Prisma.JsonValue;
  }): RecognizedProfileValue | undefined {
    if (
      record.valueType === CoachProfileValueType.TEXT &&
      record.textValue !== null
    ) {
      return record.textValue;
    }
    if (
      record.valueType === CoachProfileValueType.INTEGER &&
      record.integerValue !== null
    ) {
      return record.integerValue;
    }
    if (
      record.valueType === CoachProfileValueType.BOOLEAN &&
      record.booleanValue !== null
    ) {
      return record.booleanValue;
    }
    if (
      record.valueType === CoachProfileValueType.TEXT_LIST &&
      Array.isArray(record.textListValue) &&
      record.textListValue.every((value) => typeof value === 'string')
    ) {
      return Object.freeze([...record.textListValue]);
    }
    return undefined;
  }

  private pendingConfirmationOperationKey(
    input: ProfilePendingConfirmationCommand,
    valueFingerprint: string,
    definitionVersion: number,
  ): string {
    return (
      'profile-acquisition:' +
      createHash('sha256')
        .update(
          [
            input.userId,
            input.field,
            input.action,
            ...(input.replacementValue === undefined
              ? []
              : [JSON.stringify(input.replacementValue)]),
            input.sourceOperationKey,
            valueFingerprint,
            String(definitionVersion),
          ].join(':'),
        )
        .digest('hex')
    );
  }

  private serialize(
    field: CoachProfileAcquisitionField,
    value: RecognizedProfileValue,
    valueType: CoachProfileValueType,
    options: readonly string[],
    minimum?: number,
    maximum?: number,
  ): SerializedValue | null {
    if (valueType === CoachProfileValueType.TEXT && typeof value === 'string') {
      const normalized = value.trim();
      if (
        !normalized ||
        (options.length > 0 && !options.includes(normalized))
      ) {
        return null;
      }
      return this.serialized(normalized, null, null, Prisma.DbNull);
    }
    if (
      valueType === CoachProfileValueType.INTEGER &&
      typeof value === 'number' &&
      Number.isInteger(value) &&
      (minimum === undefined || value >= minimum) &&
      (maximum === undefined || value <= maximum)
    ) {
      return this.serialized(null, value, null, Prisma.DbNull);
    }
    if (
      valueType === CoachProfileValueType.BOOLEAN &&
      typeof value === 'boolean'
    ) {
      return this.serialized(null, null, value, Prisma.DbNull);
    }
    if (
      valueType === CoachProfileValueType.TEXT_LIST &&
      Array.isArray(value) &&
      value.every(
        (item) =>
          typeof item === 'string' &&
          item.trim().length > 0 &&
          (options.length === 0 || options.includes(item)),
      )
    ) {
      const unique = [
        ...new Set(
          value
            .filter((item): item is string => typeof item === 'string')
            .map((item) => item.trim()),
        ),
      ];
      const normalized =
        field === CoachProfileAcquisitionField.AVAILABLE_TRAINING_DAYS
          ? options.filter((option) => unique.includes(option))
          : unique.sort();
      return this.serialized(null, null, null, normalized);
    }
    return null;
  }

  private serialized(
    textValue: string | null,
    integerValue: number | null,
    booleanValue: boolean | null,
    textListValue: Prisma.InputJsonValue | typeof Prisma.DbNull,
  ): SerializedValue {
    const fingerprint = createHash('sha256')
      .update(
        JSON.stringify({
          textValue,
          integerValue,
          booleanValue,
          textListValue: textListValue === Prisma.DbNull ? null : textListValue,
        }),
      )
      .digest('hex');
    return Object.freeze({
      textValue,
      integerValue,
      booleanValue,
      textListValue,
      fingerprint,
    });
  }

  private async updateCanonicalPreferences(
    transaction: Prisma.TransactionClient,
    command: CoachProfileMutationCommand,
    serialized: SerializedValue,
  ): Promise<void> {
    if (
      command.action !== 'SET' ||
      command.status !== CoachProfileValueStatus.CONFIRMED
    ) {
      return;
    }
    if (
      command.field === CoachProfileAcquisitionField.TRAINING_TIME &&
      serialized.textValue
    ) {
      await transaction.userPreferences.upsert({
        where: { userId: command.userId },
        update: { preferredTrainingTime: serialized.textValue },
        create: {
          userId: command.userId,
          preferredTrainingTime: serialized.textValue,
        },
      });
    }
    if (
      command.field === CoachProfileAcquisitionField.MEAL_TIMES &&
      Array.isArray(serialized.textListValue)
    ) {
      const mealTimes = [...serialized.textListValue];
      await transaction.userPreferences.upsert({
        where: { userId: command.userId },
        update: { preferredMealTimes: mealTimes },
        create: {
          userId: command.userId,
          preferredMealTimes: mealTimes,
        },
      });
    }
  }

  /**
   * A3/B1 (23/10): a training level is evidence for the modality in which it
   * was declared. When the customer switches to a different modality (e.g. the
   * generic-request question answered with "crossfit" after a gym profile),
   * the old level is retired so the new modality's level is asked instead of
   * being inherited ("avançado na academia" is not "avançado no CrossFit").
   * History is kept (inactive record + audit); nothing else changes.
   */
  private async resetExperienceOnModalityChange(
    transaction: Prisma.TransactionClient,
    command: CoachProfileMutationCommand,
    previous: {
      readonly textValue: string | null;
      readonly status: CoachProfileValueStatus;
    } | null,
    serialized: SerializedValue,
    referenceDate: Date,
  ): Promise<void> {
    if (
      command.field !== CoachProfileAcquisitionField.TRAINING_MODALITY ||
      command.action !== 'SET' ||
      !previous?.textValue ||
      !serialized.textValue ||
      previous.textValue === serialized.textValue ||
      !(
        [
          CoachProfileValueStatus.CONFIRMED,
          CoachProfileValueStatus.INFERRED,
          CoachProfileValueStatus.ANSWERED_UNCONFIRMED,
        ] as CoachProfileValueStatus[]
      ).includes(previous.status)
    )
      return;
    const lockKey =
      'profile-acquisition:' +
      command.userId +
      ':' +
      CoachProfileAcquisitionField.TRAINING_EXPERIENCE;
    await transaction.$queryRaw`
      WITH advisory_lock AS (
        SELECT pg_advisory_xact_lock(hashtext(${lockKey}))
      )
      SELECT true AS "locked"
      FROM advisory_lock
    `;
    const experience = await transaction.coachProfileFieldValue.findFirst({
      where: {
        userId: command.userId,
        field: CoachProfileAcquisitionField.TRAINING_EXPERIENCE,
        isActive: true,
      },
      orderBy: [{ referenceDate: 'desc' }, { id: 'desc' }],
    });
    if (!experience) return;
    await transaction.coachProfileFieldValue.update({
      where: { id: experience.id },
      data: { isActive: false, invalidatedAt: referenceDate },
    });
    await transaction.auditLog.create({
      data: {
        userId: command.userId,
        action: 'COACH_PROFILE_FIELD_MUTATION',
        entityType: 'COACH_PROFILE_FIELD_VALUE',
        entityId: experience.id,
        metadata: {
          field: CoachProfileAcquisitionField.TRAINING_EXPERIENCE,
          result: 'EXPERIENCE_SCOPE_RESET_ON_MODALITY_CHANGE',
          previousModality: previous.textValue,
          modality: serialized.textValue,
          operation: createHash('sha256')
            .update(command.operationKey)
            .digest('hex'),
        },
      },
    });
  }

  private async audit(
    transaction: Prisma.TransactionClient,
    command: CoachProfileMutationCommand,
    entityId: string,
    result: string,
  ): Promise<void> {
    await transaction.auditLog.create({
      data: {
        userId: command.userId,
        action: 'COACH_PROFILE_FIELD_MUTATION',
        entityType: 'COACH_PROFILE_FIELD_VALUE',
        entityId,
        metadata: {
          field: command.field,
          status: command.status,
          source: command.source,
          confirmation: command.confirmation,
          definitionVersion: command.definitionVersion,
          result,
          reason: command.reason,
          operation: createHash('sha256')
            .update(command.operationKey)
            .digest('hex'),
        },
      },
    });
  }

  private result(
    status: ProfileMutationResult['status'],
    field: CoachProfileAcquisitionField,
    valueId: string | null,
    activeValueFingerprint: string | null,
    reasonCode: string,
  ): ProfileMutationResult {
    return Object.freeze({
      status,
      field,
      valueId,
      activeValueFingerprint,
      reasonCode,
    });
  }
}
