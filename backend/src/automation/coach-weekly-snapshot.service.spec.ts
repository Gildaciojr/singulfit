import {
  CoachWeeklySnapshotService,
  weeklyReportEnabled,
  type CoachWeeklySnapshot,
} from './coach-weekly-snapshot.service';
import type { PrismaService } from '../prisma/prisma.service';
import type { NutritionConsumptionSummaryService } from '../nutrition/nutrition-consumption-summary.service';
import type { CurrentNutritionPlanReaderService } from '../diet/current-nutrition-plan-reader.service';
import { CoachProactiveSchedulePolicy } from './coach-proactive-schedule.policy';

describe('Factual weekly rendering and Sunday cutoff', () => {
  const renderer = new CoachWeeklySnapshotService(
    {} as PrismaService,
    {} as NutritionConsumptionSummaryService,
    {} as CurrentNutritionPlanReaderService,
  );
  const snapshot: CoachWeeklySnapshot = {
    version: 1,
    userId: 'synthetic',
    start: '2026-08-10T03:00:00Z',
    cutoff: '2026-08-16T23:00:00Z',
    timezone: 'America/Sao_Paulo',
    name: 'Teste',
    meals: 2,
    incompleteMeals: 1,
    calories: null,
    protein: null,
    carbs: null,
    fat: null,
    hydration: [{ date: '2026-08-16', volumeMl: 1300 }],
    confirmedWorkoutReports: 1,
    weights: [],
    targets: [{ date: '2026-08-16', planId: 'old', calories: 1800 }],
  };
  const full: CoachWeeklySnapshot = {
    ...snapshot,
    meals: 14,
    incompleteMeals: 0,
    mealDays: 6,
    calories: 12900,
    protein: 600,
    carbs: 1500,
    fat: 420,
    hydration: [
      { date: '2026-08-14', volumeMl: 2500, goalMl: 2500 },
      { date: '2026-08-15', volumeMl: 1500, goalMl: 2500 },
      { date: '2026-08-16', volumeMl: 2000, goalMl: null },
    ],
    confirmedWorkoutReports: 3,
    weights: [
      { at: '2026-08-10T11:00:00Z', kg: 72.4 },
      { at: '2026-08-13T11:00:00Z', kg: 72.1 },
      { at: '2026-08-16T11:00:00Z', kg: 71.9 },
    ],
    previous: {
      meals: 10,
      incompleteMeals: 2,
      calories: 9000,
      protein: null,
      carbs: null,
      fat: null,
    },
    targets: Array.from({ length: 7 }, (_, i) => ({
      date: `2026-08-1${i}`,
      planId: 'p1',
      calories: 1800,
    })),
  };
  it('keeps Basic brief and Premium detailed within the normal WhatsApp publication size', () => {
    const input = { ...full, name: 'Teste'.repeat(1000) };
    const basic = renderer.render(input, 'BASIC');
    const premium = renderer.render(input, 'PREMIUM');
    expect(basic.length).toBeLessThanOrEqual(4000);
    expect(premium.length).toBeLessThanOrEqual(4000);
    expect(basic).not.toContain('Proteínas');
    expect(basic).not.toContain('meta planejada');
    expect(basic).not.toContain('Peso');
    expect(premium).toContain('Proteínas');
    expect(premium).toContain('Comparado à semana passada');
    for (const text of [basic, premium])
      expect(text).not.toMatch(
        /fracasso|pulou|emagreceu|engordou|compensar|falhou|meta atingida/iu,
      );
  });
  it('shows daily averages instead of a weekly total next to a daily target', () => {
    const premium = renderer.render(full);
    expect(premium).toContain(
      '~2.150 kcal por dia, em média, nos 6 dias com registro',
    );
    expect(premium).toContain('Proteínas 100 g · carboidratos 250 g');
    expect(premium).not.toContain('12.900');
    expect(renderer.render(full, 'BASIC')).toContain('~2.150 kcal por dia');
    expect(renderer.render({ ...full, mealDays: undefined })).toContain(
      '~12.900 kcal no total da semana',
    );
  });
  it('collapses an unchanged target range into a single daily target', () => {
    const premium = renderer.render(full);
    expect(premium).toContain('Sua meta planejada: 1.800 kcal por dia.');
    expect(premium).not.toContain('1.800 kcal a 1.800');
    expect(
      renderer.render({
        ...full,
        targets: [
          { date: '2026-08-15', planId: 'a', calories: 1800 },
          { date: '2026-08-16', planId: 'b', calories: 2000 },
        ],
      }),
    ).toContain('variou de 1.800 a 2.000 kcal por dia');
  });
  it('starts with a capital letter when the user has no name', () => {
    for (const plan of ['BASIC', 'PREMIUM'])
      expect(renderer.render({ ...full, name: null }, plan)).toMatch(
        /^Oi! Chegou seu resumo da semana/u,
      );
  });
  it('uses singular and plural correctly', () => {
    const one = renderer.render({
      ...full,
      meals: 1,
      mealDays: 1,
      confirmedWorkoutReports: 1,
      hydration: [{ date: '2026-08-16', volumeMl: 1300 }],
    });
    expect(one).toContain('1 treino concluído que você me contou');
    expect(one).toContain('Você registrou 1 refeição 📸');
    expect(one).toContain('1,3 L em 1 dia');
    expect(one).not.toMatch(/\b1 (relatos|treinos|refeições|dias)\b/u);
  });
  it('never prints robotic zero counts', () => {
    const empty = {
      ...snapshot,
      name: null,
      meals: 0,
      incompleteMeals: 0,
      hydration: [],
      confirmedWorkoutReports: 0,
      targets: [],
    };
    for (const plan of ['BASIC', 'PREMIUM']) {
      const text = renderer.render(empty, plan);
      expect(text).not.toMatch(/(^|\s)0 /u);
      expect(text).toContain('Nenhum treino concluído me foi contado');
    }
    expect(renderer.render(full)).not.toContain('incompletos');
  });
  it('does not print estimate disclaimers when nothing was estimated', () => {
    const text = renderer.render({
      ...snapshot,
      meals: 0,
      incompleteMeals: 0,
      targets: [],
    });
    expect(text).not.toMatch(/estimativa|estimar/iu);
  });
  it('keeps the Premium tone free of legal-report disclaimers', () => {
    const premium = renderer.render(full);
    expect(premium).not.toMatch(
      /Não avalio|não comprova|não contam como realizados|não o consumo total comprovado|Não são calorias consumidas|não vou avaliar/iu,
    );
    expect(premium.match(/sem culpa/giu) ?? []).toHaveLength(1);
  });
  it('explains incomplete nutrition in one sentence instead of per-field placeholders', () => {
    const premium = renderer.render(snapshot);
    expect(premium).toContain(
      'Em uma delas faltaram detalhes para estimar calorias e macros, então não vou chutar números.',
    );
    expect(premium).not.toContain('dados incompletos');
    expect(premium).not.toContain('Proteínas');
    const basic = renderer.render({ ...snapshot, incompleteMeals: 2 }, 'BASIC');
    expect(basic).toContain(
      'Em 2 delas faltaram detalhes para estimar calorias,',
    );
    expect(basic).not.toContain('macros');
  });
  it('shows water in liters with a daily average and counts goal days only where a goal exists', () => {
    const premium = renderer.render(full);
    expect(premium).toContain('6 L em 3 dias — média de 2 L por dia.');
    expect(premium).toContain(
      '🎯 Meta de água alcançada em 1 de 2 dias com registro.',
    );
    expect(premium).not.toMatch(/\d ml/u);
    expect(renderer.render(full, 'BASIC')).not.toContain('🎯');
  });
  it('keeps actual partial coverage and separates planned targets from observed intake', () => {
    const answer = renderer.render(snapshot);
    expect(answer).toContain('Você registrou 2 refeições');
    expect(answer).toContain('1,3 L em 1 dia');
    expect(answer).toContain('1 treino concluído que você me contou');
    expect(answer).toContain('Sua meta planejada: 1.800 kcal por dia.');
    expect(answer).not.toMatch(/kcal por dia, em média/u);
  });
  it('does not turn an empty week into failed adherence or positive achievements', () => {
    const answer = renderer.render({
      ...snapshot,
      meals: 0,
      incompleteMeals: 0,
      hydration: [],
      confirmedWorkoutReports: 0,
      targets: [],
    });
    expect(answer).toContain(
      'ausência de registro não significa falta de cuidado',
    );
    expect(answer).toContain('não quer dizer que você deixou de comer');
    expect(answer).toContain('Nenhum registro de água nesta semana');
    expect(answer).not.toContain('Destaque');
    expect(answer).not.toContain('1.800');
  });
  it('shows weight only as recorded values without interpreting the change', () => {
    const premium = renderer.render(full);
    expect(premium).toContain('10/08: 72,4 kg → 16/08: 71,9 kg');
    expect(premium).not.toContain('72,1');
  });
  describe('weekly highlight', () => {
    const highlight = (text: string) =>
      text.split('\n').find((line) => line.startsWith('✨'));
    const scattered = [
      { date: '2026-08-13', volumeMl: 1800 },
      { date: '2026-08-15', volumeMl: 3000 },
    ];
    it('prefers an unordered water streak over repeating workouts', () => {
      const text = renderer.render({
        ...full,
        hydration: [...full.hydration].reverse(),
      });
      expect(highlight(text)).toBe(
        '✨ Destaque: 3 dias seguidos registrando sua água 🔥',
      );
    });
    it('uses meal consistency when there is no water streak', () => {
      expect(
        highlight(renderer.render({ ...full, hydration: scattered })),
      ).toContain('registrou refeições em 6 dias da semana');
    });
    it('names the best water day when nothing stronger exists', () => {
      expect(
        highlight(
          renderer.render({ ...full, mealDays: 2, hydration: scattered }),
        ),
      ).toBe('✨ Destaque: seu melhor dia de água foi sábado, com 3 L.');
    });
    it('celebrates more meals than last week only on Basic, where it is not shown elsewhere', () => {
      const input = { ...full, mealDays: 2, hydration: [] };
      expect(highlight(renderer.render(input, 'BASIC'))).toBe(
        '✨ Destaque: 14 refeições registradas, contra 10 na semana passada 👏',
      );
      expect(highlight(renderer.render(input))).toContain('3 treinos');
    });
    it('falls back to workouts only when no better highlight exists', () => {
      expect(highlight(renderer.render(snapshot))).toBe(
        '✨ Destaque: 1 treino concluído nesta semana.',
      );
      expect(highlight(renderer.render(full))).not.toContain('treino');
    });
  });
  describe('workouts from the session log', () => {
    it('adds partial sessions without turning them into completed ones', () => {
      const text = renderer.render({
        ...full,
        confirmedWorkoutReports: 2,
        partialWorkoutReports: 1,
      });
      expect(text).toContain(
        '2 treinos concluídos e 1 feito em parte que você me contou.',
      );
      const onlyPartial = renderer.render({
        ...snapshot,
        meals: 0,
        incompleteMeals: 0,
        hydration: [],
        confirmedWorkoutReports: 0,
        partialWorkoutReports: 2,
        targets: [],
      });
      expect(onlyPartial).toContain(
        '2 treinos feitos em parte que você me contou — cada pedaço conta!',
      );
      expect(onlyPartial).not.toContain('Semana sem registros');
    });
    it('shows the estimated workout energy only on Premium, as information', () => {
      const input = {
        ...full,
        confirmedWorkoutReports: 3,
        workoutKcal: { min: 540, max: 780, sessions: 2 },
      };
      const premium = renderer.render(input);
      expect(premium).toContain(
        'Gasto estimado: ~540–780 kcal (em 2 treinos com estimativa).',
      );
      expect(premium).not.toMatch(/compens|comer mais|liberad/iu);
      expect(renderer.render(input, 'BASIC')).not.toContain('Gasto estimado');
      expect(
        renderer.render({
          ...input,
          workoutKcal: { min: 300, max: 300, sessions: 3 },
        }),
      ).toContain('Gasto estimado: ~300 kcal.');
      expect(renderer.render({ ...input, workoutKcal: null })).not.toContain(
        'Gasto estimado',
      );
    });
  });

  describe('build counts workouts', () => {
    const cutoff = new Date('2026-10-25T23:00:00Z');
    function builder(
      logs: {
        operationKey: string;
        status: 'COMPLETED' | 'PARTIAL';
        estimatedKcalMin: number | null;
        estimatedKcalMax: number | null;
      }[],
      firstLogAt: Date | null,
    ) {
      const prisma = {
        user: {
          findUniqueOrThrow: jest.fn().mockResolvedValue({
            name: 'Ana Lima',
            preferences: { timezone: 'America/Sao_Paulo' },
          }),
        },
        nutritionIntakeRecord: {
          findMany: jest.fn().mockResolvedValue([]),
          findFirst: jest.fn().mockResolvedValue(null),
        },
        coachMessage: {
          findMany: jest.fn().mockResolvedValue([
            {
              idempotencyKey: 'old-report',
              generatedAt: new Date('2026-10-20T12:00:00Z'),
            },
            {
              idempotencyKey: 'mirrored-report',
              generatedAt: new Date('2026-10-22T12:00:00Z'),
            },
          ]),
        },
        progressSnapshot: { findMany: jest.fn().mockResolvedValue([]) },
        workoutSessionLog: {
          findMany: jest.fn().mockResolvedValue(logs),
          findFirst: jest
            .fn()
            .mockResolvedValue(firstLogAt ? { reportedAt: firstLogAt } : null),
        },
      };
      const consumption = {
        summarize: jest.fn().mockResolvedValue({
          calories: 0,
          protein: 0,
          carbs: 0,
          fat: 0,
          mealCount: 0,
          incompleteMealCount: 0,
        }),
      };
      const plans = { getApplicableAt: jest.fn().mockResolvedValue(null) };
      return {
        prisma,
        build: () =>
          new CoachWeeklySnapshotService(
            prisma as unknown as PrismaService,
            consumption as unknown as NutritionConsumptionSummaryService,
            plans as unknown as CurrentNutritionPlanReaderService,
          ).build('user-id', cutoff),
      };
    }

    it('counts logs plus only the conversation reports older than the first log', async () => {
      const subject = builder(
        [
          {
            operationKey: 'coach:mirrored-report',
            status: 'COMPLETED',
            estimatedKcalMin: 180,
            estimatedKcalMax: 260,
          },
          {
            operationKey: 'proactive:reminder-1',
            status: 'COMPLETED',
            estimatedKcalMin: null,
            estimatedKcalMax: null,
          },
          {
            operationKey: 'proactive:reminder-2',
            status: 'PARTIAL',
            estimatedKcalMin: null,
            estimatedKcalMax: null,
          },
        ],
        new Date('2026-10-21T12:00:00Z'),
      );

      await expect(subject.build()).resolves.toMatchObject({
        confirmedWorkoutReports: 3, // mirrored + proactive + old legacy
        partialWorkoutReports: 1,
        workoutKcal: { min: 180, max: 260, sessions: 1 },
      });
      expect(subject.prisma.workoutSessionLog.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: {
            userId: 'user-id',
            occurredAt: { gte: new Date('2026-10-19T03:00:00Z'), lte: cutoff },
            reportedAt: { lte: cutoff },
            OR: [{ voidedAt: null }, { voidedAt: { gt: cutoff } }],
          },
        }),
      );
    });

    it('keeps the previous CoachMessage count while the user has no log yet', async () => {
      await expect(builder([], null).build()).resolves.toMatchObject({
        confirmedWorkoutReports: 2,
        partialWorkoutReports: 0,
        workoutKcal: null,
      });
    });
  });
  const clock = new CoachProactiveSchedulePolicy();
  it('sends after local Sunday 20h and catches up on Monday without changing the weekly cutoff', () => {
    const preferences = {
      timezone: 'America/Sao_Paulo',
      preferredWakeUpTime: '08:00',
      preferredSleepTime: '23:00',
    };
    expect(
      clock.weeklySummarySlot(new Date('2026-08-16T22:59:00Z'), preferences),
    ).toBeNull();
    expect(
      clock.weeklySummarySlot(new Date('2026-08-16T23:01:00Z'), preferences),
    ).toMatchObject({
      cutoff: new Date('2026-08-16T23:00:00Z'),
      range: { start: new Date('2026-08-10T03:00:00Z') },
    });
    expect(
      clock.weeklySummarySlot(new Date('2026-08-17T12:00:00Z'), preferences),
    ).toMatchObject({ cutoff: new Date('2026-08-16T23:00:00Z') });
  });
  it('honors quiet hours and computes local Sunday across DST', () => {
    const preferences = {
      timezone: 'America/New_York',
      preferredWakeUpTime: '08:00',
      preferredSleepTime: '19:00',
    };
    expect(
      clock.weeklySummarySlot(new Date('2026-03-09T12:29:00Z'), preferences),
    ).toBeNull();
    expect(
      clock.weeklySummarySlot(new Date('2026-03-09T12:30:00Z'), preferences),
    ).toMatchObject({
      cutoff: new Date('2026-03-09T00:00:00Z'),
      scheduledFor: new Date('2026-03-09T12:30:00Z'),
    });
  });
});

describe('Independent factual weekly rollout', () => {
  const id = '0f6e2d9a-8ad9-4bd7-9a09-661744d332d2';
  it('defaults OFF and permits only explicitly listed internal users', () => {
    expect(weeklyReportEnabled(id)).toBe(false);
    expect(weeklyReportEnabled(id, 'CANARY', id)).toBe(true);
    expect(
      weeklyReportEnabled('bd3acff0-0206-44ca-ae5c-a18732d7f214', 'CANARY', id),
    ).toBe(false);
    expect(weeklyReportEnabled(id, 'GLOBAL')).toBe(false);
    expect(weeklyReportEnabled(id, 'GLOBAL', '', 'true')).toBe(true);
  });
  it.each(['*', 'test@example.com', '12345678900', id + ',invalid', id + ','])(
    'rejects malformed allowlist %s even with global authorization',
    (ids) => {
      expect(weeklyReportEnabled(id, 'CANARY', ids)).toBe(false);
      expect(weeklyReportEnabled(id, 'GLOBAL', ids, 'true')).toBe(false);
    },
  );
  it('fails closed for non-string settings and unsupported modes', () => {
    expect(weeklyReportEnabled(id, true, id)).toBe(false);
    expect(weeklyReportEnabled(id, 'CANARY', [id])).toBe(false);
    expect(weeklyReportEnabled(id, 'GLOBAL', '', true)).toBe(false);
    expect(weeklyReportEnabled(id, 'global', '', 'true')).toBe(false);
  });
});
