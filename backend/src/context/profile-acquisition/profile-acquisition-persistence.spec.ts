import { Test } from '@nestjs/testing';
import {
  type CoachProfileAcquisitionCycle,
  CoachProfileAcquisitionCycleStatus,
  CoachProfileAcquisitionField,
  CoachProfileConfirmationState,
  CoachProfileValueSource,
  CoachProfileValueStatus,
  CoachProfileValueType,
} from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { CoachProfileFieldRegistryService } from './coach-profile-field-registry.service';
import {
  CoachProfileMutationCommandFactoryService,
  CoachProfileMutationService,
} from './coach-profile-mutation.service';
import { ProfileAcquisitionCycleService } from './profile-acquisition-cycle.service';
import { ProfileAnswerRecognizerService } from './profile-answer-recognizer.service';
import { ProfileAcquisitionOperationalConfigService } from './profile-acquisition-operational-config.service';
import { ProfileQuestionSpecificationService } from './profile-question.service';

describe('Structured profile acquisition persistence', () => {
  const referenceDate = '2026-07-16T12:00:00.000Z';

  function statefulCycleSubject(
    initial: CoachProfileAcquisitionCycle,
  ): Readonly<{
    readonly cycles: ProfileAcquisitionCycleService;
    readonly records: CoachProfileAcquisitionCycle[];
  }> {
    const records = [initial];
    let queue = Promise.resolve();
    const transaction = {
      $queryRaw: jest.fn().mockResolvedValue([{ locked: true }]),
      auditLog: { create: jest.fn().mockResolvedValue({ id: 'audit-id' }) },
      coachProfileAcquisitionCycle: {
        findFirst: jest.fn(
          ({ where }: { where: { userId: string; active: boolean } }) =>
            records
              .filter(
                (record) =>
                  record.userId === where.userId &&
                  record.active === where.active,
              )
              .sort(
                (left, right) =>
                  right.referenceDate.getTime() - left.referenceDate.getTime(),
              )[0] ?? null,
        ),
        findUnique: jest.fn().mockResolvedValue(null),
        update: jest.fn(
          ({
            where,
            data,
          }: {
            where: { id: string };
            data: Partial<CoachProfileAcquisitionCycle>;
          }) => {
            const record = records.find((value) => value.id === where.id);
            if (!record) throw new Error('Cycle not found');
            Object.assign(record, data);
            return record;
          },
        ),
        create: jest.fn(
          ({
            data,
          }: {
            data: Omit<
              CoachProfileAcquisitionCycle,
              'id' | 'createdAt' | 'updatedAt'
            >;
          }) => {
            const record: CoachProfileAcquisitionCycle = {
              ...data,
              id: `cycle-${records.length + 1}`,
              createdAt: new Date(referenceDate),
              updatedAt: new Date(referenceDate),
            };
            records.push(record);
            return record;
          },
        ),
      },
    };
    const prisma = {
      $transaction: <T>(
        callback: (client: typeof transaction) => Promise<T>,
      ): Promise<T> => {
        const result = queue.then(() => callback(transaction));
        queue = result.then(
          () => undefined,
          () => undefined,
        );
        return result;
      },
    };
    const config = {
      get: jest.fn().mockReturnValue({ mode: 'INTERNAL' }),
    };
    return Object.freeze({
      cycles: new ProfileAcquisitionCycleService(
        prisma as unknown as PrismaService,
        config as unknown as ProfileAcquisitionOperationalConfigService,
      ),
      records,
    });
  }

  function statefulCycle(
    overrides: Partial<CoachProfileAcquisitionCycle> = {},
  ): CoachProfileAcquisitionCycle {
    return {
      id: 'expired-cycle',
      userId: 'user-id',
      field: CoachProfileAcquisitionField.PHYSICAL_LIMITATIONS,
      status: CoachProfileAcquisitionCycleStatus.CONFIRMATION_PENDING,
      questionKind: 'SHORT_TEXT_LIST',
      questionVersion: 1,
      logicalTurn: 1,
      origin: 'WORKOUT_V2_PRODUCTIVE_GENERATION:root',
      operationKey: 'expired-operation',
      active: true,
      resultCode: 'ANSWERED:old-token',
      confirmationState: CoachProfileConfirmationState.PENDING,
      referenceDate: new Date('2026-07-15T12:00:00.000Z'),
      askedAt: new Date('2026-07-15T12:00:01.000Z'),
      answeredAt: new Date('2026-07-15T12:00:02.000Z'),
      expiresAt: new Date('2026-07-15T13:00:00.000Z'),
      cooldownUntil: null,
      completedAt: null,
      sourceMessageId: 'old-request',
      createdAt: new Date('2026-07-15T12:00:00.000Z'),
      updatedAt: new Date('2026-07-15T12:00:00.000Z'),
      ...overrides,
    };
  }

  function transaction() {
    return {
      $queryRaw: jest.fn().mockResolvedValue([{ locked: true }]),
      coachProfileFieldValue: {
        findUnique: jest.fn().mockResolvedValue(null),
        findFirst: jest.fn().mockResolvedValue(null),
        create: jest.fn().mockImplementation(({ data }) =>
          Promise.resolve({
            id: 'value-id',
            valueFingerprint: data.valueFingerprint,
          }),
        ),
        update: jest.fn(),
        updateMany: jest.fn(),
      },
      coachProfileAcquisitionCycle: {
        findUnique: jest.fn().mockResolvedValue(null),
        findFirst: jest.fn().mockResolvedValue(null),
        create: jest.fn().mockImplementation(({ data }) =>
          Promise.resolve({
            id: 'cycle-id',
            field: data.field,
            status: data.status,
            questionVersion: data.questionVersion,
          }),
        ),
        update: jest.fn(),
        updateMany: jest.fn(),
      },
      userPreferences: {
        upsert: jest.fn(),
      },
      auditLog: {
        create: jest.fn(),
      },
    };
  }

  async function subject(mode: 'OFF' | 'INTERNAL' = 'INTERNAL') {
    const tx = transaction();
    const prisma = {
      coachProfileFieldValue: {
        findFirst: jest.fn(),
      },
      $transaction: jest.fn(
        async (callback: (client: typeof tx) => Promise<unknown>) =>
          callback(tx),
      ),
    };
    const module = await Test.createTestingModule({
      providers: [
        CoachProfileFieldRegistryService,
        ProfileQuestionSpecificationService,
        ProfileAnswerRecognizerService,
        CoachProfileMutationCommandFactoryService,
        CoachProfileMutationService,
        ProfileAcquisitionCycleService,
        {
          provide: ProfileAcquisitionOperationalConfigService,
          useValue: {
            get: jest.fn().mockReturnValue({
              mode,
              questionExpirationHours: 48,
            }),
          },
        },
        { provide: PrismaService, useValue: prisma },
      ],
    }).compile();
    return {
      prisma,
      tx,
      registry: module.get(CoachProfileFieldRegistryService),
      questions: module.get(ProfileQuestionSpecificationService),
      recognizer: module.get(ProfileAnswerRecognizerService),
      factory: module.get(CoachProfileMutationCommandFactoryService),
      mutations: module.get(CoachProfileMutationService),
      cycles: module.get(ProfileAcquisitionCycleService),
    };
  }

  it.each([
    [
      CoachProfileAcquisitionField.TARGET_DISTANCE,
      '2,5 km',
      2500,
      'target-distance-message',
    ],
    [
      CoachProfileAcquisitionField.CURRENT_RUNNING_DISTANCE,
      'hoje consigo correr 3 km',
      3000,
      'current-running-distance-message',
    ],
  ])(
    'persists canonical meters for %s',
    async (field, rawAnswer, expectedMeters, sourceOperationKey) => {
      const test = await subject();
      const answer = test.recognizer.recognize(
        test.questions.forField(field, 'MISSING_CONTEXTUAL_FIELD'),
        rawAnswer,
      );
      expect(answer).toMatchObject({
        disposition: 'RECOGNIZED',
        valueType: CoachProfileValueType.INTEGER,
        value: expectedMeters,
      });
      const command = test.factory.create({
        userId: 'user-id',
        answer,
        source: CoachProfileValueSource.USER_REPORTED,
        referenceDate,
        sourceOperationKey,
        reason: 'INITIAL_ANSWER',
      });
      if (!command)
        throw new Error('Expected running distance mutation command');
      await expect(test.mutations.execute(command)).resolves.toMatchObject({
        status: 'CREATED',
        field,
      });
      expect(test.tx.coachProfileFieldValue.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          field,
          valueType: CoachProfileValueType.INTEGER,
          integerValue: expectedMeters,
          status: CoachProfileValueStatus.CONFIRMED,
          isActive: true,
        }),
      });
    },
  );

  it.each(
    new CoachProfileFieldRegistryService()
      .all()
      .filter(
        (definition) =>
          definition.confirmationPolicy === 'EXPLICIT_ON_CONFLICT',
      ),
  )('requires confirmation of changed $field values', async (definition) => {
    const test = await subject();
    test.tx.coachProfileFieldValue.findFirst.mockResolvedValue({
      id: 'previous',
      status: CoachProfileValueStatus.CONFIRMED,
      valueFingerprint: 'previous-fingerprint',
    });
    const answer = test.recognizer.recognize(
      test.questions.forField(definition.field, 'MISSING_CONTEXTUAL_FIELD'),
      definition.valueType === CoachProfileValueType.BOOLEAN
        ? 'sim'
        : 'creatina',
    );
    const command = test.factory.create({
      userId: 'user-a',
      answer,
      source: CoachProfileValueSource.USER_REPORTED,
      referenceDate,
      sourceOperationKey: 'correction',
      reason: 'PROFILE_UPDATE',
    });
    if (!command) throw new Error('Expected valid command');
    await expect(test.mutations.execute(command)).resolves.toMatchObject({
      status: 'REQUIRES_CONFIRMATION',
    });
    expect(test.tx.coachProfileFieldValue.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        status: CoachProfileValueStatus.ANSWERED_UNCONFIRMED,
        confirmationState: CoachProfileConfirmationState.PENDING,
        previousValueId: 'previous',
      }),
    });
  });

  it.each(
    new CoachProfileFieldRegistryService()
      .all()
      .filter(
        (definition) =>
          definition.updatePolicy === 'APPEND_UNIQUE_WITH_HISTORY',
      ),
  )('preserves existing unique entries for $field', async (definition) => {
    const test = await subject();
    test.tx.coachProfileFieldValue.findFirst.mockResolvedValue({
      id: 'previous',
      status: CoachProfileValueStatus.CONFIRMED,
      valueType: CoachProfileValueType.TEXT_LIST,
      textListValue: ['arroz'],
      valueFingerprint: 'previous-fingerprint',
    });
    const answer = test.recognizer.recognize(
      test.questions.forField(definition.field, 'MISSING_CONTEXTUAL_FIELD'),
      'feijão',
    );
    const command = test.factory.create({
      userId: 'user-a',
      answer,
      source: CoachProfileValueSource.USER_REPORTED,
      referenceDate,
      sourceOperationKey: 'append',
      reason: 'PROFILE_UPDATE',
    });
    if (!command) throw new Error('Expected valid command');
    await test.mutations.execute(command);
    expect(test.tx.coachProfileFieldValue.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        textListValue: ['arroz', 'feijão'],
        previousValueId: 'previous',
      }),
    });
  });

  it('keeps persistence and acquisition cycles inert while mode is OFF', async () => {
    const test = await subject('OFF');
    const mutation = await test.mutations.execute({
      action: 'SET',
      userId: 'user-id',
      field: CoachProfileAcquisitionField.WEEKLY_FREQUENCY,
      value: 3,
      source: CoachProfileValueSource.USER_CONFIRMED,
      confirmation: CoachProfileConfirmationState.CONFIRMED,
      status: CoachProfileValueStatus.CONFIRMED,
      referenceDate,
      operationKey: 'disabled-operation',
      reason: 'INITIAL_ANSWER',
      definitionVersion: 1,
    });
    const cycle = await test.cycles.prepare({
      userId: 'user-id',
      specification: test.questions.forField(
        CoachProfileAcquisitionField.WEEKLY_FREQUENCY,
        'MISSING_REQUIRED_FIELD',
      ),
      logicalTurn: 1,
      origin: 'INTERNAL_HARNESS',
      operationKey: 'disabled-cycle',
      referenceDate,
      expiresAt: '2026-07-18T12:00:00.000Z',
    });
    expect(mutation).toMatchObject({
      status: 'REJECTED',
      reasonCode: 'ACQUISITION_DISABLED',
    });
    expect(cycle).toMatchObject({
      status: 'REJECTED',
      reasonCode: 'ACQUISITION_DISABLED',
    });
    expect(test.tx.$queryRaw).not.toHaveBeenCalled();
  });

  it('creates a typed immutable command and persists it under an advisory lock', async () => {
    const test = await subject();
    const specification = test.questions.forField(
      CoachProfileAcquisitionField.TRAINING_MODALITY,
      'MISSING_CONTEXTUAL_FIELD',
    );
    const answer = test.recognizer.recognize(specification, 'academia');
    const command = test.factory.create({
      userId: 'user-id',
      answer,
      source: CoachProfileValueSource.USER_REPORTED,
      referenceDate,
      sourceOperationKey: 'message-id',
      reason: 'INITIAL_ANSWER',
    });
    expect(command).not.toBeNull();
    if (!command) throw new Error('Comando esperado');
    const result = await test.mutations.execute(command);

    expect(result).toMatchObject({ status: 'CREATED', valueId: 'value-id' });
    expect(command.operationKey).toMatch(/^profile-acquisition:[a-f0-9]{64}$/);
    expect(Object.isFrozen(command)).toBe(true);
    expect(test.tx.$queryRaw).toHaveBeenCalledTimes(1);
    expect(test.tx.coachProfileFieldValue.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        field: CoachProfileAcquisitionField.TRAINING_MODALITY,
        textValue: 'GYM_STRENGTH',
        status: CoachProfileValueStatus.CONFIRMED,
        isActive: true,
      }),
    });
    expect(test.tx.auditLog.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        metadata: expect.not.objectContaining({
          rawAnswer: expect.anything(),
        }),
      }),
    });
  });

  it('persists explicitly answered training weekdays as a confirmed typed list', async () => {
    const test = await subject();
    const specification = test.questions.forField(
      CoachProfileAcquisitionField.AVAILABLE_TRAINING_DAYS,
      'MISSING_CONTEXTUAL_FIELD',
    );
    const answer = test.recognizer.recognize(
      specification,
      'segunda, terça, quinta e sábado',
    );
    const command = test.factory.create({
      userId: 'user-id',
      answer,
      source: CoachProfileValueSource.USER_REPORTED,
      referenceDate,
      sourceOperationKey: 'training-days-message-id',
      reason: 'INITIAL_ANSWER',
    });
    if (!command) throw new Error('Comando de dias de treino esperado');

    await expect(test.mutations.execute(command)).resolves.toMatchObject({
      status: 'CREATED',
      field: CoachProfileAcquisitionField.AVAILABLE_TRAINING_DAYS,
    });
    expect(test.tx.coachProfileFieldValue.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        field: CoachProfileAcquisitionField.AVAILABLE_TRAINING_DAYS,
        valueType: CoachProfileValueType.TEXT_LIST,
        textListValue: ['MONDAY', 'TUESDAY', 'THURSDAY', 'SATURDAY'],
        status: CoachProfileValueStatus.CONFIRMED,
        isActive: true,
      }),
    });
  });

  it('returns DUPLICATE for a durable operation and does not create history twice', async () => {
    const test = await subject();
    test.tx.coachProfileFieldValue.findUnique.mockResolvedValue({
      id: 'existing-id',
      valueFingerprint: 'fingerprint',
    });
    const result = await test.mutations.execute({
      action: 'SET',
      userId: 'user-id',
      field: CoachProfileAcquisitionField.WEEKLY_FREQUENCY,
      value: 3,
      source: CoachProfileValueSource.USER_CONFIRMED,
      confirmation: CoachProfileConfirmationState.CONFIRMED,
      status: CoachProfileValueStatus.CONFIRMED,
      referenceDate,
      operationKey: 'stable-operation',
      reason: 'INITIAL_ANSWER',
      definitionVersion: 1,
    });
    expect(result.status).toBe('DUPLICATE');
    expect(test.tx.coachProfileFieldValue.create).not.toHaveBeenCalled();
  });

  it('persists confirmed empty allergies with a real fingerprint and remains idempotent', async () => {
    const test = await subject();
    const command = {
      action: 'SET' as const,
      userId: 'user-id',
      field: CoachProfileAcquisitionField.ALLERGIES,
      value: Object.freeze([]),
      source: CoachProfileValueSource.USER_CONFIRMED,
      confirmation: CoachProfileConfirmationState.CONFIRMED,
      status: CoachProfileValueStatus.CONFIRMED,
      referenceDate,
      operationKey: 'confirmed-empty-allergies',
      reason: 'CONFIRMED_ABSENCE' as const,
      definitionVersion: 1,
    };

    await expect(test.mutations.execute(command)).resolves.toMatchObject({
      status: 'CREATED',
      field: CoachProfileAcquisitionField.ALLERGIES,
    });
    const createInput = test.tx.coachProfileFieldValue.create.mock.calls[0][0];
    expect(createInput.data).toMatchObject({
      field: CoachProfileAcquisitionField.ALLERGIES,
      valueType: CoachProfileValueType.TEXT_LIST,
      textListValue: [],
      status: CoachProfileValueStatus.CONFIRMED,
      confirmationState: CoachProfileConfirmationState.CONFIRMED,
      isActive: true,
    });
    expect(createInput.data.valueFingerprint).toMatch(/^[a-f0-9]{64}$/);

    test.tx.coachProfileFieldValue.findUnique.mockResolvedValue({
      id: 'value-id',
      valueFingerprint: createInput.data.valueFingerprint,
    });
    await expect(test.mutations.execute(command)).resolves.toMatchObject({
      status: 'DUPLICATE',
      field: CoachProfileAcquisitionField.ALLERGIES,
    });
    expect(test.tx.coachProfileFieldValue.create).toHaveBeenCalledTimes(1);
  });

  it('persists confirmed empty medical conditions as a typed text list', async () => {
    const test = await subject();
    const command = {
      action: 'SET' as const,
      userId: 'user-id',
      field: CoachProfileAcquisitionField.MEDICAL_CONDITIONS,
      value: Object.freeze([]),
      source: CoachProfileValueSource.USER_CONFIRMED,
      confirmation: CoachProfileConfirmationState.CONFIRMED,
      status: CoachProfileValueStatus.CONFIRMED,
      referenceDate,
      operationKey: 'confirmed-empty-medical-conditions',
      reason: 'CONFIRMED_ABSENCE' as const,
      definitionVersion: 1,
    };

    await expect(test.mutations.execute(command)).resolves.toMatchObject({
      status: 'CREATED',
      field: CoachProfileAcquisitionField.MEDICAL_CONDITIONS,
    });
    expect(test.tx.coachProfileFieldValue.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        field: CoachProfileAcquisitionField.MEDICAL_CONDITIONS,
        valueType: CoachProfileValueType.TEXT_LIST,
        textListValue: [],
        status: CoachProfileValueStatus.CONFIRMED,
        confirmationState: CoachProfileConfirmationState.CONFIRMED,
        isActive: true,
      }),
    });
  });

  it('does not silently overwrite a conflicting confirmed value', async () => {
    const test = await subject();
    test.tx.coachProfileFieldValue.findFirst.mockResolvedValue({
      id: 'current-id',
      status: CoachProfileValueStatus.CONFIRMED,
      valueFingerprint: 'old-fingerprint',
    });
    const result = await test.mutations.execute({
      action: 'SET',
      userId: 'user-id',
      field: CoachProfileAcquisitionField.SESSION_DURATION_MINUTES,
      value: 60,
      source: CoachProfileValueSource.USER_REPORTED,
      confirmation: CoachProfileConfirmationState.PENDING,
      status: CoachProfileValueStatus.ANSWERED_UNCONFIRMED,
      referenceDate,
      operationKey: 'conflicting-operation',
      previousValueFingerprint: 'old-fingerprint',
      reason: 'PROFILE_UPDATE',
      definitionVersion: 1,
    });
    expect(result.status).toBe('CONFLICT');
    expect(test.tx.coachProfileFieldValue.update).not.toHaveBeenCalled();
    expect(test.tx.coachProfileFieldValue.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        status: CoachProfileValueStatus.CONFLICTED,
        isActive: false,
        previousValueId: 'current-id',
      }),
    });
  });

  it('records refusal without replacing an existing confirmed value', async () => {
    const test = await subject();
    test.tx.coachProfileFieldValue.findFirst.mockResolvedValue({
      id: 'current-id',
      status: CoachProfileValueStatus.CONFIRMED,
      valueFingerprint: 'old-fingerprint',
    });
    const result = await test.mutations.execute({
      action: 'NO_VALUE',
      userId: 'user-id',
      field: CoachProfileAcquisitionField.FOOD_BUDGET_LEVEL,
      source: CoachProfileValueSource.USER_REPORTED,
      confirmation: CoachProfileConfirmationState.NOT_REQUIRED,
      status: CoachProfileValueStatus.DECLINED,
      referenceDate,
      operationKey: 'declined-operation',
      reason: 'INITIAL_ANSWER',
      definitionVersion: 1,
    });
    expect(result.status).toBe('CREATED');
    expect(test.tx.coachProfileFieldValue.update).not.toHaveBeenCalled();
    expect(test.tx.coachProfileFieldValue.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        status: CoachProfileValueStatus.DECLINED,
        isActive: false,
      }),
    });
  });

  it('keeps one active question, expires stale state and preserves logical time', async () => {
    const test = await subject();
    const specification = test.questions.forField(
      CoachProfileAcquisitionField.TRAINING_EXPERIENCE,
      'MISSING_REQUIRED_FIELD',
    );
    const command = {
      userId: 'user-id',
      specification,
      logicalTurn: 4,
      origin: 'INTERNAL_HARNESS',
      operationKey: 'question-operation',
      referenceDate,
      expiresAt: '2026-07-18T12:00:00.000Z',
    };
    const created = await test.cycles.prepare(command);
    expect(created).toMatchObject({
      status: 'CREATED',
      cycleStatus: CoachProfileAcquisitionCycleStatus.PENDING,
    });
    expect(test.tx.$queryRaw).toHaveBeenCalledTimes(1);

    test.tx.coachProfileAcquisitionCycle.findFirst.mockResolvedValue({
      id: 'active-id',
      status: CoachProfileAcquisitionCycleStatus.ASKED,
      expiresAt: new Date('2026-07-17T12:00:00.000Z'),
    });
    const blocked = await test.cycles.prepare({
      ...command,
      operationKey: 'second-question',
    });
    expect(blocked.status).toBe('QUESTION_ALREADY_ACTIVE');
    expect(test.tx.coachProfileAcquisitionCycle.create).toHaveBeenCalledTimes(
      1,
    );
  });

  it.each([
    [
      'pending empty',
      CoachProfileAcquisitionField.PHYSICAL_LIMITATIONS,
      'não tenho',
      CoachProfileValueStatus.ANSWERED_UNCONFIRMED,
      CoachProfileConfirmationState.PENDING,
      'REQUIRES_CONFIRMATION',
    ],
    [
      'pending non-empty',
      CoachProfileAcquisitionField.PHYSICAL_LIMITATIONS,
      'dor no joelho',
      CoachProfileValueStatus.ANSWERED_UNCONFIRMED,
      CoachProfileConfirmationState.PENDING,
      'REQUIRES_CONFIRMATION',
    ],
    [
      'always explicit confirmed',
      CoachProfileAcquisitionField.PHYSICAL_LIMITATIONS,
      'não tenho',
      CoachProfileValueStatus.CONFIRMED,
      CoachProfileConfirmationState.CONFIRMED,
      'REQUIRES_CONFIRMATION',
    ],
    [
      'explicit-on-conflict confirmed',
      CoachProfileAcquisitionField.RETURNING_AFTER_BREAK,
      'não',
      CoachProfileValueStatus.CONFIRMED,
      CoachProfileConfirmationState.CONFIRMED,
      'UNCHANGED',
    ],
    [
      'implicit field',
      CoachProfileAcquisitionField.WEEKLY_FREQUENCY,
      '3',
      CoachProfileValueStatus.CONFIRMED,
      CoachProfileConfirmationState.CONFIRMED,
      'UNCHANGED',
    ],
  ] as const)(
    'keeps %s same-value mutation semantically correct',
    async (
      _caseName,
      field,
      rawAnswer,
      status,
      confirmationState,
      expectedStatus,
    ) => {
      const test = await subject();
      const answer = test.recognizer.recognize(
        test.questions.forField(field, 'MISSING_CONTEXTUAL_FIELD'),
        rawAnswer,
      );
      const initial = test.factory.create({
        userId: 'user-id',
        answer,
        source: CoachProfileValueSource.USER_REPORTED,
        referenceDate,
        sourceOperationKey: `initial-${field}`,
        reason: 'INITIAL_ANSWER',
      });
      if (!initial || initial.action !== 'SET')
        throw new Error('Expected a value-setting mutation command');
      await test.mutations.execute({
        ...initial,
        status,
        confirmation: confirmationState,
      });
      const initialCreate =
        test.tx.coachProfileFieldValue.create.mock.calls[0][0].data;
      test.tx.coachProfileFieldValue.findFirst.mockResolvedValue({
        id: 'current-id',
        status,
        confirmationState,
        valueFingerprint: initialCreate.valueFingerprint,
      });
      const replay = await test.mutations.execute({
        ...initial,
        status,
        confirmation: confirmationState,
        operationKey: `replay-${field}`,
      });

      expect(replay).toMatchObject({
        status: expectedStatus,
        reasonCode:
          expectedStatus === 'REQUIRES_CONFIRMATION'
            ? 'CONFIRMATION_REQUIRED'
            : 'VALUE_UNCHANGED',
      });
      if (_caseName !== 'always explicit confirmed') {
        expect(test.tx.coachProfileFieldValue.create).toHaveBeenLastCalledWith({
          data: expect.objectContaining({ isActive: false }),
        });
      }
    },
  );

  it('keeps an unexpired active cycle unchanged during expiry reconciliation', async () => {
    const test = await subject();
    test.tx.coachProfileAcquisitionCycle.findFirst.mockResolvedValue({
      id: 'active-id',
      field: CoachProfileAcquisitionField.TRAINING_EXPERIENCE,
      expiresAt: new Date('2026-07-16T12:00:01.000Z'),
    });

    await test.cycles.expireActiveIfNeeded({
      userId: 'user-id',
      referenceDate,
      resultCode: 'EXPIRED:request-token',
    });

    expect(test.tx.coachProfileAcquisitionCycle.update).not.toHaveBeenCalled();
  });

  it.each([
    CoachProfileAcquisitionCycleStatus.ASKED,
    CoachProfileAcquisitionCycleStatus.CONFIRMATION_PENDING,
  ])(
    'expires active %s cycles at the reference-date boundary',
    async (status) => {
      const test = await subject();
      test.tx.coachProfileAcquisitionCycle.findFirst.mockResolvedValue({
        id: 'active-id',
        field: CoachProfileAcquisitionField.PHYSICAL_LIMITATIONS,
        status,
        active: true,
        confirmationState: CoachProfileConfirmationState.PENDING,
        expiresAt: new Date(referenceDate),
      });

      await test.cycles.expireActiveIfNeeded({
        userId: 'user-id',
        referenceDate,
        resultCode: 'EXPIRED:request-token',
      });

      expect(test.tx.coachProfileAcquisitionCycle.update).toHaveBeenCalledWith({
        where: { id: 'active-id' },
        data: {
          active: false,
          status: CoachProfileAcquisitionCycleStatus.EXPIRED,
          completedAt: new Date(referenceDate),
          resultCode: 'EXPIRED:request-token',
        },
      });
      expect(test.tx.auditLog.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          action: 'PROFILE_ACQUISITION_CYCLE_COMPLETED',
          entityId: 'active-id',
        }),
      });
    },
  );

  it('serializes concurrent expiry of the live confirmation-pending fixture', async () => {
    const test = statefulCycleSubject(statefulCycle());
    await expect(
      Promise.all([
        test.cycles.expireActiveIfNeeded({
          userId: 'user-id',
          referenceDate,
          resultCode: 'EXPIRED:first-token',
        }),
        test.cycles.expireActiveIfNeeded({
          userId: 'user-id',
          referenceDate,
          resultCode: 'EXPIRED:second-token',
        }),
      ]),
    ).resolves.toEqual([undefined, undefined]);

    expect(test.records).toHaveLength(1);
    expect(test.records[0]).toMatchObject({
      status: CoachProfileAcquisitionCycleStatus.EXPIRED,
      active: false,
      completedAt: new Date(referenceDate),
      resultCode: 'EXPIRED:first-token',
      confirmationState: CoachProfileConfirmationState.PENDING,
    });
  });

  it('does not change an unexpired confirmation-pending cycle in the stateful harness', async () => {
    const test = statefulCycleSubject(
      statefulCycle({ expiresAt: new Date('2026-07-16T12:00:01.000Z') }),
    );

    await test.cycles.expireActiveIfNeeded({
      userId: 'user-id',
      referenceDate,
      resultCode: 'EXPIRED:request-token',
    });

    expect(test.records).toEqual([
      expect.objectContaining({
        status: CoachProfileAcquisitionCycleStatus.CONFIRMATION_PENDING,
        active: true,
        completedAt: null,
        resultCode: 'ANSWERED:old-token',
      }),
    ]);
  });

  it('expires at the exact reference-date boundary in the stateful harness', async () => {
    const test = statefulCycleSubject(
      statefulCycle({ expiresAt: new Date(referenceDate) }),
    );

    await test.cycles.expireActiveIfNeeded({
      userId: 'user-id',
      referenceDate,
      resultCode: 'EXPIRED:request-token',
    });

    expect(test.records[0]).toMatchObject({
      status: CoachProfileAcquisitionCycleStatus.EXPIRED,
      active: false,
      completedAt: new Date(referenceDate),
      resultCode: 'EXPIRED:request-token',
    });
  });

  it('keeps at most one active cycle when expiry races preparation', async () => {
    const test = statefulCycleSubject(statefulCycle());
    const specification = {
      field: CoachProfileAcquisitionField.TRAINING_EXPERIENCE,
      questionKind: 'SINGLE_CHOICE' as const,
      responseType: 'OPTION' as const,
      allowedOptions: [],
      allowsFreeText: false,
      confirmationPolicy: 'IMPLICIT_ON_VALID_RESPONSE' as const,
      reasonCode: 'MISSING_CONTEXTUAL_FIELD' as const,
      version: 1,
      templateCode: 'PROFILE_QUESTION_TRAINING_EXPERIENCE_V1',
    };

    await expect(
      Promise.all([
        test.cycles.expireActiveIfNeeded({
          userId: 'user-id',
          referenceDate,
          resultCode: 'EXPIRED:request-token',
        }),
        test.cycles.prepare({
          userId: 'user-id',
          specification,
          logicalTurn: 2,
          origin: 'WORKOUT_V2_PRODUCTIVE_GENERATION:new-request',
          operationKey: 'new-operation',
          referenceDate,
          expiresAt: '2026-07-18T12:00:00.000Z',
          sourceMessageId: 'new-request',
        }),
      ]),
    ).resolves.toEqual([
      undefined,
      expect.objectContaining({ status: 'CREATED' }),
    ]);

    expect(test.records).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: 'expired-cycle',
          status: CoachProfileAcquisitionCycleStatus.EXPIRED,
          active: false,
        }),
      ]),
    );
    expect(test.records.filter((record) => record.active)).toHaveLength(1);
  });

  it('persists answer, confirmation pending, refusal and expiration without raw text', async () => {
    const test = await subject();
    test.tx.coachProfileAcquisitionCycle.findUnique.mockResolvedValue({
      id: 'cycle-id',
      userId: 'user-id',
      field: CoachProfileAcquisitionField.FOOD_INTOLERANCES,
      active: true,
      status: CoachProfileAcquisitionCycleStatus.ASKED,
      confirmationState: CoachProfileConfirmationState.PENDING,
      expiresAt: new Date('2026-07-18T12:00:00.000Z'),
      answeredAt: null,
    });
    const pending = await test.cycles.complete({
      userId: 'user-id',
      cycleId: 'cycle-id',
      outcome: 'ANSWERED',
      resultCode: 'VALUE_RECOGNIZED',
      referenceDate,
    });
    expect(pending.status).toBe('CONFIRMATION_PENDING');
    expect(test.tx.coachProfileAcquisitionCycle.update).toHaveBeenCalledWith({
      where: { id: 'cycle-id' },
      data: expect.objectContaining({
        active: true,
        status: CoachProfileAcquisitionCycleStatus.CONFIRMATION_PENDING,
        resultCode: 'VALUE_RECOGNIZED',
      }),
    });
    expect(test.tx.auditLog.create).toHaveBeenLastCalledWith({
      data: expect.objectContaining({
        metadata: expect.not.objectContaining({
          rawAnswer: expect.anything(),
        }),
      }),
    });
  });

  it('marks a question only after send and claims one response deterministically', async () => {
    const test = await subject();
    const cycle = {
      id: 'cycle-id',
      userId: 'user-id',
      field: CoachProfileAcquisitionField.WEEKLY_FREQUENCY,
      active: true,
      status: CoachProfileAcquisitionCycleStatus.PENDING,
      confirmationState: CoachProfileConfirmationState.NOT_REQUIRED,
      askedAt: null,
      expiresAt: new Date('2026-07-18T12:00:00.000Z'),
      resultCode: null,
    };
    test.tx.coachProfileAcquisitionCycle.findUnique.mockResolvedValue(cycle);
    test.tx.coachProfileAcquisitionCycle.findFirst.mockResolvedValue(null);
    test.tx.coachProfileAcquisitionCycle.update.mockResolvedValue({
      ...cycle,
      status: CoachProfileAcquisitionCycleStatus.ASKED,
      askedAt: new Date(referenceDate),
    });

    await expect(
      test.cycles.markAsked({
        userId: 'user-id',
        cycleId: 'cycle-id',
        askedAt: referenceDate,
      }),
    ).resolves.toMatchObject({
      status: 'MARKED',
      cycleStatus: CoachProfileAcquisitionCycleStatus.ASKED,
    });

    test.tx.coachProfileAcquisitionCycle.findUnique.mockResolvedValue({
      ...cycle,
      status: CoachProfileAcquisitionCycleStatus.ASKED,
      askedAt: new Date(referenceDate),
    });
    const claimed = await test.cycles.claimResponse({
      userId: 'user-id',
      cycleId: 'cycle-id',
      messageId: 'answer-message-id',
      receivedAt: '2026-07-16T12:05:00.000Z',
    });
    expect(claimed).toMatchObject({
      status: 'CLAIMED',
      claimCode: expect.stringMatching(/^PROCESSING:[a-f0-9]{64}$/),
    });
    expect(
      test.tx.coachProfileAcquisitionCycle.update,
    ).toHaveBeenLastCalledWith({
      where: { id: 'cycle-id' },
      data: {
        resultCode: expect.stringMatching(/^PROCESSING:[a-f0-9]{64}$/),
      },
    });
  });

  it('confirms a persisted typed pending value without recovering raw text', async () => {
    const test = await subject();
    const pendingValue = {
      id: 'pending-id',
      userId: 'user-id',
      field: CoachProfileAcquisitionField.FOOD_INTOLERANCES,
      valueType: CoachProfileValueType.TEXT_LIST,
      textValue: null,
      integerValue: null,
      booleanValue: null,
      textListValue: ['LACTOSE'],
      valueFingerprint: 'pending-fingerprint',
      status: CoachProfileValueStatus.ANSWERED_UNCONFIRMED,
    };
    test.prisma.coachProfileFieldValue.findFirst.mockResolvedValue(
      pendingValue,
    );
    test.tx.coachProfileFieldValue.findFirst.mockResolvedValue(pendingValue);

    await expect(
      test.mutations.resolvePendingConfirmation({
        userId: 'user-id',
        field: CoachProfileAcquisitionField.FOOD_INTOLERANCES,
        action: 'CONFIRM',
        referenceDate,
        sourceOperationKey: 'confirmation-message-id',
      }),
    ).resolves.toMatchObject({
      status: 'UPDATED',
      field: CoachProfileAcquisitionField.FOOD_INTOLERANCES,
    });
    expect(test.tx.coachProfileFieldValue.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        textListValue: ['LACTOSE'],
        status: CoachProfileValueStatus.CONFIRMED,
        previousValueId: 'pending-id',
      }),
    });
  });
});
