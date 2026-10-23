import type { WorkoutWeekday } from '@prisma/client';
import type { PrismaService } from '../../prisma/prisma.service';
import { CurrentWorkoutPlanReaderService } from './current-workout-plan-reader.service';
import type { CurrentWorkoutPlanV2 } from './current-workout-plan-reader.contract';
import { WorkoutPlanV2StoredDocumentParser } from './workout-plan-v2-stored-document.parser';
import { compileWorkoutWeeklyProgram } from './workout-weekly-program.compiler';
import { weeklyProgramFixture } from './workout-weekly-program.fixtures';

function reader(timezone = 'America/Sao_Paulo', confirmedCalendar = true) {
  const f = weeklyProgramFixture('HOME');
  const candidate = compileWorkoutWeeklyProgram(
    JSON.stringify(f.program),
    f.context,
    f.strategy,
    f.blueprint,
  );
  const weekdays: readonly WorkoutWeekday[] = ['MONDAY', 'WEDNESDAY', 'FRIDAY'];
  const plan: CurrentWorkoutPlanV2 = {
    implementation: 'V2',
    aggregateId: 'synthetic-plan',
    userId: 'synthetic-user',
    aiJobId: 'synthetic-job',
    timezone,
    document: {
      ...candidate,
      schemaVersion: 2,
      lifecycleReason: 'CREATION',
      replacesPlanReference: null,
      referenceDate: '2026-10-19',
      strategy: f.strategy,
      appliedConstraints: [],
      personalizationFactors: [],
      validation: { status: 'VALID', issues: [] },
      generationMetadata: {
        engineVersion: 2,
        promptVersionId: 'synthetic-prompt',
        aiJobId: 'synthetic-job',
        operationKey: 'synthetic-operation',
        model: 'offline',
        generatedAt: '2026-10-19T12:00:00Z',
        reused: false,
      },
    },
    calendar: candidate.sessions.map((session, index) => ({
      sessionSequence: session.sequence,
      weekday: confirmedCalendar ? weekdays[index] : null,
    })),
  };
  const service = new CurrentWorkoutPlanReaderService(
    {} as PrismaService,
    new WorkoutPlanV2StoredDocumentParser(),
  );
  const read = jest
    .spyOn(service, 'read')
    .mockResolvedValue({ status: 'AVAILABLE', plan });
  return { service, read };
}

describe('A3: workout calendar queries keep a civil-date cursor', () => {
  it('resolves yesterday to the previous date instead of a future weekday', async () => {
    const { service } = reader();
    const result = await service.presentCanonicalDay(
      'synthetic-user',
      'mostre meu treino de ontem',
      new Date('2026-10-22T12:00:00Z'),
    );
    expect(result.resolvedLocalDate).toBe('2026-10-21');
    expect(result.content).toContain('Sessão 2');
    expect(result.content).not.toContain('Sessão 1');
  });

  it('resolves the next-workout alias and advances from the last consulted date', async () => {
    const { service } = reader();
    const now = new Date('2026-10-19T12:00:00Z');
    const first = await service.presentCanonicalDay(
      'synthetic-user',
      'o que treino depois?',
      now,
    );
    expect(first.resolvedLocalDate).toBe('2026-10-21');
    expect(first.content).toContain('Sessão 2');
    const second = await service.presentCanonicalDay(
      'synthetic-user',
      'o que treino depois?',
      now,
      first.resolvedLocalDate,
    );
    expect(second.resolvedLocalDate).toBe('2026-10-23');
    expect(second.content).toContain('Sessão 3');
  });

  it.each([
    ['America/Sao_Paulo', '2026-10-22T01:00:00Z', '2026-10-20'],
    ['Pacific/Kiritimati', '2026-10-21T12:00:00Z', '2026-10-21'],
    ['America/New_York', '2026-11-01T17:00:00Z', '2026-10-31'],
    ['America/New_York', '2026-03-08T16:00:00Z', '2026-03-07'],
  ])(
    'uses the civil day in %s across midnight and daylight-saving changes',
    async (timezone, instant, yesterday) => {
      const { service } = reader(timezone);
      const result = await service.presentCanonicalDay(
        'synthetic-user',
        'ontem',
        new Date(instant),
      );
      expect(result.resolvedLocalDate).toBe(yesterday);
    },
  );

  it('does not invent a resolved date without a confirmed calendar', async () => {
    const { service } = reader('America/Sao_Paulo', false);
    const result = await service.presentCanonicalDay(
      'synthetic-user',
      'ontem',
      new Date('2026-10-22T12:00:00Z'),
    );
    expect(result.resolvedLocalDate).toBeUndefined();
    expect(result.content).toContain('calendário confirmado');
  });
});
