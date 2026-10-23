import { Test } from '@nestjs/testing';
import {
  CoachProfileAcquisitionField as F,
  CoachProfileConfirmationState,
  CoachProfileValueSource,
  CoachProfileValueStatus,
  CoachProfileValueType,
} from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { CoachProfileFieldRegistryService } from './coach-profile-field-registry.service';
import { CoachProfileMutationService } from './coach-profile-mutation.service';
import { ProfileAcquisitionOperationalConfigService } from './profile-acquisition-operational-config.service';

// A3/B1 (23/10): "avançado na academia" is not "avançado no CrossFit". When
// the customer switches modality, the old level is retired so it is asked
// for the new modality instead of being inherited.
const at = '2026-10-23T15:00:00.000Z';

function record(field: F, textValue: string, status: CoachProfileValueStatus) {
  return {
    id: `${field}-id`,
    userId: 'user-id',
    field,
    valueType: CoachProfileValueType.TEXT,
    textValue,
    integerValue: null,
    booleanValue: null,
    textListValue: null,
    valueFingerprint: `fp-${textValue}`,
    status,
    source: CoachProfileValueSource.USER_REPORTED,
    confirmationState: CoachProfileConfirmationState.CONFIRMED,
    definitionVersion: 1,
    referenceDate: new Date('2026-10-01T12:00:00.000Z'),
    operationKey: `op-${field}`,
    previousValueId: null,
    isActive: true,
    confirmedAt: null,
    invalidatedAt: null,
    createdAt: new Date('2026-10-01T12:00:00.000Z'),
    updatedAt: new Date('2026-10-01T12:00:00.000Z'),
  };
}

async function subject(
  modality: ReturnType<typeof record> | null,
  experience: ReturnType<typeof record> | null,
) {
  const tx = {
    $queryRaw: jest.fn().mockResolvedValue([{ locked: true }]),
    coachProfileFieldValue: {
      findUnique: jest.fn().mockResolvedValue(null),
      findFirst: jest.fn(({ where }: { where: { field: F } }) =>
        Promise.resolve(
          where.field === F.TRAINING_MODALITY
            ? modality
            : where.field === F.TRAINING_EXPERIENCE
              ? experience
              : null,
        ),
      ),
      create: jest.fn(({ data }) =>
        Promise.resolve({ id: 'new-id', valueFingerprint: data.valueFingerprint }),
      ),
      update: jest.fn(),
      updateMany: jest.fn(),
    },
    userPreferences: { upsert: jest.fn() },
    auditLog: { create: jest.fn() },
  };
  const module = await Test.createTestingModule({
    providers: [
      CoachProfileFieldRegistryService,
      CoachProfileMutationService,
      {
        provide: ProfileAcquisitionOperationalConfigService,
        useValue: {
          get: jest.fn().mockReturnValue({ mode: 'INTERNAL', questionExpirationHours: 48 }),
        },
      },
      {
        provide: PrismaService,
        useValue: {
          coachProfileFieldValue: { findFirst: jest.fn() },
          $transaction: jest.fn(async (callback: (client: typeof tx) => unknown) =>
            callback(tx),
          ),
        },
      },
    ],
  }).compile();
  const registry = module.get(CoachProfileFieldRegistryService);
  const service = module.get(CoachProfileMutationService);
  const setModality = (value: string) =>
    service.execute({
      userId: 'user-id',
      field: F.TRAINING_MODALITY,
      action: 'SET',
      value,
      status: CoachProfileValueStatus.CONFIRMED,
      source: CoachProfileValueSource.USER_CONFIRMED,
      confirmation: CoachProfileConfirmationState.CONFIRMED,
      definitionVersion: registry.get(F.TRAINING_MODALITY).definitionVersion,
      referenceDate: at,
      operationKey: `modality-${value}`,
      reason: 'INITIAL_ANSWER',
    } as never);
  return { tx, setModality };
}

const retired = (tx: Awaited<ReturnType<typeof subject>>['tx']) =>
  tx.coachProfileFieldValue.update.mock.calls.some(
    ([call]) =>
      call.where.id === `${F.TRAINING_EXPERIENCE}-id` &&
      call.data.isActive === false,
  );

describe('training level is scoped to its modality (A3/B1)', () => {
  it('retires the gym level when the customer switches to CrossFit', async () => {
    const { tx, setModality } = await subject(
      record(F.TRAINING_MODALITY, 'GYM_STRENGTH', CoachProfileValueStatus.CONFIRMED),
      record(F.TRAINING_EXPERIENCE, 'ADVANCED', CoachProfileValueStatus.CONFIRMED),
    );
    await expect(setModality('CROSSFIT')).resolves.toMatchObject({
      field: F.TRAINING_MODALITY,
    });
    expect(retired(tx)).toBe(true);
    expect(tx.auditLog.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        entityId: `${F.TRAINING_EXPERIENCE}-id`,
        metadata: expect.objectContaining({
          result: 'EXPERIENCE_SCOPE_RESET_ON_MODALITY_CHANGE',
          previousModality: 'GYM_STRENGTH',
          modality: 'CROSSFIT',
        }),
      }),
    });
  });

  it('keeps the level when the same modality is confirmed again', async () => {
    const { tx, setModality } = await subject(
      record(F.TRAINING_MODALITY, 'CROSSFIT', CoachProfileValueStatus.CONFIRMED),
      record(F.TRAINING_EXPERIENCE, 'ADVANCED', CoachProfileValueStatus.CONFIRMED),
    );
    await setModality('CROSSFIT');
    expect(retired(tx)).toBe(false);
  });

  it('keeps the level when the modality is set for the first time', async () => {
    const { tx, setModality } = await subject(
      null,
      record(F.TRAINING_EXPERIENCE, 'BEGINNER', CoachProfileValueStatus.CONFIRMED),
    );
    await setModality('GYM_STRENGTH');
    expect(retired(tx)).toBe(false);
  });

  it('does nothing when no level was saved', async () => {
    const { tx, setModality } = await subject(
      record(F.TRAINING_MODALITY, 'GYM_STRENGTH', CoachProfileValueStatus.CONFIRMED),
      null,
    );
    await setModality('RUNNING');
    expect(tx.coachProfileFieldValue.update).not.toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: `${F.TRAINING_EXPERIENCE}-id` } }),
    );
  });
});
