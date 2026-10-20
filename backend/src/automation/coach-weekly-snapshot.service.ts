import { isUUID } from 'class-validator';
import { Injectable } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { NutritionConsumptionSummaryService } from '../nutrition/nutrition-consumption-summary.service';
import { CurrentNutritionPlanReaderService } from '../diet/current-nutrition-plan-reader.service';
import { CoachProactiveSchedulePolicy } from './coach-proactive-schedule.policy';
import { hydrationTotal } from '../nutrition/nutrition-intake-evidence.policy';

/** Independent factual-weekly rollout. Malformed configuration always fails closed. */
export function weeklyReportEnabled(
  userId: string,
  mode: unknown = 'OFF',
  allowlist: unknown = '',
  globalAuthorized: unknown = 'false',
): boolean {
  if (
    !isUUID(userId) ||
    typeof mode !== 'string' ||
    typeof allowlist !== 'string' ||
    typeof globalAuthorized !== 'string'
  )
    return false;
  const selected = mode.trim();
  const global = globalAuthorized.trim();
  if (
    !['OFF', 'CANARY', 'GLOBAL'].includes(selected) ||
    !['true', 'false'].includes(global)
  )
    return false;
  const ids = allowlist.trim()
    ? allowlist.split(',').map((id) => id.trim().toLowerCase())
    : [];
  if (ids.some((id) => !isUUID(id))) return false;
  if (selected === 'CANARY') return ids.includes(userId.toLowerCase());
  return selected === 'GLOBAL' && global === 'true';
}

export interface CoachWeeklySnapshot {
  readonly version: 1;
  readonly userId: string;
  readonly start: string;
  readonly cutoff: string;
  readonly timezone: string;
  readonly name: string | null;
  readonly meals: number;
  readonly incompleteMeals: number;
  /** Local days with at least one counted meal; absent on older snapshots. */
  readonly mealDays?: number;
  readonly calories: number | null;
  readonly protein: number | null;
  readonly carbs: number | null;
  readonly fat: number | null;
  readonly hydration: readonly {
    date: string;
    volumeMl: number | null;
    goalMl?: number | null;
  }[];
  readonly confirmedWorkoutReports: number;
  /** Workout log PARTIAL sessions; absent on older snapshots. */
  readonly partialWorkoutReports?: number;
  /** Sum of planned-session estimates of completed logs that carry one. */
  readonly workoutKcal?: { min: number; max: number; sessions: number } | null;
  readonly weights: readonly { at: string; kg: number }[];
  readonly previous?: {
    meals: number;
    incompleteMeals: number;
    calories: number | null;
    protein: number | null;
    carbs: number | null;
    fat: number | null;
  };
  readonly targets: readonly {
    date: string;
    planId: string | null;
    calories: number | null;
  }[];
}

@Injectable()
export class CoachWeeklySnapshotService {
  private readonly clock = new CoachProactiveSchedulePolicy();
  constructor(
    private readonly prisma: PrismaService,
    private readonly consumption: NutritionConsumptionSummaryService,
    private readonly plans: CurrentNutritionPlanReaderService,
  ) {}

  async build(userId: string, cutoff: Date): Promise<CoachWeeklySnapshot> {
    const user = await this.prisma.user.findUniqueOrThrow({
      where: { id: userId },
      select: { name: true, preferences: { select: { timezone: true } } },
    });
    const timezone = this.clock.timezone(user.preferences?.timezone);
    const range = this.clock.localWeekRange(cutoff, timezone);
    const [nutrition, water, workouts, weights, sessionLogs, firstLog] =
      await Promise.all([
        this.consumption.summarize({
          userId,
          period: 'THIS_WEEK',
          referenceDate: cutoff,
          timezone,
          confirmedOnly: true,
        }),
        this.prisma.nutritionIntakeRecord.findMany({
          where: {
            userId,
            kind: { in: ['WATER_ADD', 'WATER_TOTAL'] },
            OR: [{ voidedAt: null }, { voidedAt: { gt: cutoff } }],
            reportedAt: { lte: cutoff },
            occurredAt: { gte: range.start, lte: cutoff },
          },
          orderBy: [{ reportedAt: 'asc' }, { sourceMessageId: 'asc' }],
        }),
        this.prisma.coachMessage.findMany({
          where: {
            userId,
            generatedAt: { gte: range.start, lte: cutoff },
            AND: [
              { context: { path: ['canonicalIntent'], equals: 'WORKOUT' } },
              {
                context: {
                  path: ['continuationEvidence', 'consumption'],
                  equals: 'CONFIRMED',
                },
              },
            ],
          },
          select: { idempotencyKey: true, generatedAt: true },
        }),
        this.prisma.progressSnapshot.findMany({
          where: { userId, createdAt: { gte: range.start, lte: cutoff } },
          orderBy: { createdAt: 'asc' },
          select: { createdAt: true, weightKg: true },
        }),
        this.prisma.workoutSessionLog.findMany({
          where: {
            userId,
            occurredAt: { gte: range.start, lte: cutoff },
            reportedAt: { lte: cutoff },
            OR: [{ voidedAt: null }, { voidedAt: { gt: cutoff } }],
          },
          select: {
            operationKey: true,
            status: true,
            estimatedKcalMin: true,
            estimatedKcalMax: true,
          },
        }),
        this.prisma.workoutSessionLog.findFirst({
          where: { userId },
          orderBy: { reportedAt: 'asc' },
          select: { reportedAt: true },
        }),
      ]);
    // Transition: conversation reports older than the user's first log exist only
    // as CoachMessages. Newer ones are always mirrored (or deduplicated) in the log.
    const legacyWorkouts = workouts.filter(
      (record) => !firstLog || record.generatedAt < firstLog.reportedAt,
    );
    const completedLogs = sessionLogs.filter(
      (log) => log.status === 'COMPLETED',
    );
    const estimated = completedLogs.filter(
      (log) => log.estimatedKcalMin !== null && log.estimatedKcalMax !== null,
    );
    const groups = new Map<string, typeof water>();
    for (const record of water) {
      const date = new Intl.DateTimeFormat('en-CA', {
        timeZone: timezone,
      }).format(record.occurredAt);
      groups.set(date, [...(groups.get(date) ?? []), record]);
    }
    const hydration = await Promise.all(
      [...groups].map(async ([date, records]) => {
        const end = this.clock.localDayRange(
          records[0].occurredAt,
          timezone,
        ).end;
        const goal = await this.prisma.nutritionIntakeRecord.findFirst({
          where: {
            userId,
            kind: 'WATER_GOAL',
            OR: [
              { voidedAt: null },
              {
                voidedAt: {
                  gt: new Date(Math.min(end.getTime() - 1, cutoff.getTime())),
                },
              },
            ],
            reportedAt: {
              lte: new Date(Math.min(end.getTime() - 1, cutoff.getTime())),
            },
          },
          orderBy: { reportedAt: 'desc' },
          select: { volumeMl: true },
        });
        return {
          date,
          volumeMl: hydrationTotal(records),
          goalMl: goal?.volumeMl ?? null,
        };
      }),
    );
    const targets: {
      date: string;
      planId: string | null;
      calories: number | null;
    }[] = [];
    let day = range.start;
    while (day <= cutoff) {
      const end = this.clock.localDayRange(day, timezone).end;
      const applicable = await this.plans.getApplicableAt(
        userId,
        new Date(Math.min(end.getTime() - 1, cutoff.getTime())),
      );
      const calories =
        applicable?.implementation === 'LEGACY'
          ? applicable.dailyCaloriesTarget
          : applicable &&
              applicable.document.strategy.energyTargetKcal.status !==
                'NOT_SET' &&
              applicable.document.strategy.energyTargetKcal.status !==
                'REQUIRES_CONFIRMATION'
            ? applicable.document.strategy.energyTargetKcal.value
            : null;
      targets.push({
        date: new Intl.DateTimeFormat('en-CA', { timeZone: timezone }).format(
          day,
        ),
        planId: applicable?.id ?? null,
        calories,
      });
      day = end;
    }
    const previous = await this.consumption.summarize({
      userId,
      period: 'THIS_WEEK',
      referenceDate: new Date(range.start.getTime() - 1),
      knownAt: cutoff,
      timezone,
      confirmedOnly: true,
    });
    return {
      previous: {
        meals: previous.mealCount,
        incompleteMeals: previous.incompleteMealCount ?? 0,
        calories: previous.calories,
        protein: previous.protein,
        carbs: previous.carbs,
        fat: previous.fat,
      },
      version: 1,
      userId,
      start: range.start.toISOString(),
      cutoff: cutoff.toISOString(),
      timezone,
      name: user.name?.trim().split(/\s+/u, 1)[0] ?? null,
      meals: nutrition.mealCount,
      incompleteMeals: nutrition.incompleteMealCount ?? 0,
      mealDays: nutrition.mealDays,
      calories: nutrition.calories,
      protein: nutrition.protein,
      carbs: nutrition.carbs,
      fat: nutrition.fat,
      hydration,
      confirmedWorkoutReports: new Set([
        ...completedLogs.map((log) => log.operationKey),
        ...legacyWorkouts.map((record) => `coach:${record.idempotencyKey}`),
      ]).size,
      partialWorkoutReports: sessionLogs.length - completedLogs.length,
      workoutKcal: estimated.length
        ? {
            min: estimated.reduce((sum, log) => sum + log.estimatedKcalMin!, 0),
            max: estimated.reduce((sum, log) => sum + log.estimatedKcalMax!, 0),
            sessions: estimated.length,
          }
        : null,
      weights: weights
        .filter(
          (record) =>
            Number.isFinite(record.weightKg.toNumber()) &&
            record.weightKg.toNumber() > 0,
        )
        .map((record) => ({
          at: record.createdAt.toISOString(),
          kg: record.weightKg.toNumber(),
        })),
      targets,
    };
  }

  render(snapshot: CoachWeeklySnapshot, planType: string = 'PREMIUM'): string {
    const premium = planType !== 'BASIC';
    const format = (value: number, digits = 0) =>
      new Intl.NumberFormat('pt-BR', { maximumFractionDigits: digits }).format(
        value,
      );
    const plural = (count: number, one: string, many: string) =>
      `${format(count)} ${count === 1 ? one : many}`;
    const liters = (ml: number) => `${format(ml / 1000, 1)} L`;
    const date = (value: string) =>
      new Date(value).toLocaleDateString('pt-BR', {
        timeZone: snapshot.timezone,
        day: '2-digit',
        month: '2-digit',
      });
    const name = snapshot.name?.slice(0, 60);
    const mealDays =
      snapshot.mealDays && snapshot.mealDays > 0 ? snapshot.mealDays : null;
    const perDay = (value: number) => (mealDays ? value / mealDays : value);
    const scope = mealDays
      ? `por dia, em média, nos ${plural(mealDays, 'dia', 'dias')} com registro`
      : 'no total da semana';
    const lines = [
      name
        ? `Oi, ${name}! Chegou seu resumo da semana 💚`
        : 'Oi! Chegou seu resumo da semana 💚',
      `*${date(snapshot.start)} a ${date(snapshot.cutoff)}*`,
      '',
      '*🥗 Alimentação*',
    ];
    if (!snapshot.meals)
      lines.push(
        'Nenhuma refeição registrada por aqui nesta semana. Tudo bem — isso não quer dizer que você deixou de comer.',
      );
    else {
      lines.push(
        `Você registrou ${plural(snapshot.meals, 'refeição', 'refeições')} 📸`,
      );
      if (snapshot.calories === null)
        lines.push(
          snapshot.incompleteMeals
            ? `Em ${snapshot.incompleteMeals === 1 ? 'uma' : format(snapshot.incompleteMeals)} delas faltaram detalhes para estimar calorias${premium ? ' e macros' : ''}, então não vou chutar números.`
            : `Faltaram detalhes para estimar calorias${premium ? ' e macros' : ''}, então não vou chutar números.`,
        );
      else {
        lines.push(
          `Estimativa: ~${format(perDay(snapshot.calories))} kcal ${scope}.`,
        );
        if (
          premium &&
          snapshot.protein !== null &&
          snapshot.carbs !== null &&
          snapshot.fat !== null
        )
          lines.push(
            `Proteínas ${format(perDay(snapshot.protein))} g · carboidratos ${format(perDay(snapshot.carbs))} g · gorduras ${format(perDay(snapshot.fat))} g${mealDays ? ' por dia' : ' na semana'}.`,
          );
        else if (premium)
          lines.push(
            'Nem todas as refeições trouxeram detalhes para estimar os macros.',
          );
      }
    }
    if (premium) {
      const targets = snapshot.targets.flatMap((target) =>
        target.calories !== null ? [target.calories] : [],
      );
      if (targets.length) {
        const low = Math.min(...targets);
        const high = Math.max(...targets);
        lines.push(
          low === high
            ? `Sua meta planejada: ${format(low)} kcal por dia.`
            : `Sua meta planejada variou de ${format(low)} a ${format(high)} kcal por dia.`,
        );
      }
    }
    lines.push('', '*💧 Água*');
    const waterDays = snapshot.hydration.filter(
      (day) => day.volumeMl !== null && day.volumeMl > 0,
    );
    if (!waterDays.length) lines.push('Nenhum registro de água nesta semana.');
    else {
      const total = waterDays.reduce((sum, day) => sum + day.volumeMl!, 0);
      lines.push(
        `${liters(total)} em ${plural(waterDays.length, 'dia', 'dias')} — média de ${liters(total / waterDays.length)} por dia.`,
      );
      const knownGoals = waterDays.filter(
        (day) => day.goalMl !== null && day.goalMl !== undefined,
      );
      if (premium && knownGoals.length) {
        const reached = knownGoals.filter(
          (day) => day.volumeMl! >= day.goalMl!,
        ).length;
        lines.push(
          reached
            ? `🎯 Meta de água alcançada em ${reached} de ${plural(knownGoals.length, 'dia', 'dias')} com registro.`
            : 'A meta de água ainda não apareceu nos dias registrados — um copo a mais por dia já faz diferença.',
        );
      }
    }
    const partial = snapshot.partialWorkoutReports ?? 0;
    const partialText = plural(partial, 'feito em parte', 'feitos em parte');
    lines.push(
      '',
      '*💪 Treinos*',
      snapshot.confirmedWorkoutReports
        ? `${plural(snapshot.confirmedWorkoutReports, 'treino concluído', 'treinos concluídos')}${partial ? ` e ${partialText}` : ''} que você me contou. Mandou bem!`
        : partial
          ? `${plural(partial, 'treino feito em parte', 'treinos feitos em parte')} que você me contou — cada pedaço conta!`
          : 'Nenhum treino concluído me foi contado. Treinou? Me avisa que eu registro!',
    );
    if (premium && snapshot.workoutKcal) {
      const kcal = snapshot.workoutKcal;
      lines.push(
        `Gasto estimado: ~${kcal.min === kcal.max ? format(kcal.min) : `${format(kcal.min)}–${format(kcal.max)}`} kcal${kcal.sessions === snapshot.confirmedWorkoutReports ? '' : ` (em ${plural(kcal.sessions, 'treino', 'treinos')} com estimativa)`}.`,
      );
    }
    if (premium && snapshot.weights.length) {
      const shown =
        snapshot.weights.length > 1
          ? [snapshot.weights[0], snapshot.weights[snapshot.weights.length - 1]]
          : snapshot.weights;
      lines.push(
        '',
        '*📈 Peso registrado*',
        shown
          .map((weight) => `${date(weight.at)}: ${format(weight.kg, 1)} kg`)
          .join(' → '),
      );
    }
    if (premium && snapshot.previous?.meals && snapshot.meals)
      lines.push(
        '',
        '*↔️ Comparado à semana passada*',
        `${plural(snapshot.previous.meals, 'refeição registrada', 'refeições registradas')} antes, ${format(snapshot.meals)} agora.${snapshot.meals > snapshot.previous.meals ? ' Mais registros, acompanhamento mais certeiro 👏' : ''}`,
      );
    const empty =
      !snapshot.meals &&
      !waterDays.length &&
      !snapshot.confirmedWorkoutReports &&
      !partial;
    // Highlight the strongest fact not already shown above; workouts only as a fallback.
    const day = (value: string) => new Date(`${value}T12:00:00Z`);
    const waterDates = waterDays
      .map((entry) => day(entry.date).getTime())
      .sort((a, b) => a - b);
    let waterStreak = 0;
    for (let i = 0, run = 0; i < waterDates.length; i++) {
      run = i && waterDates[i] - waterDates[i - 1] === 86_400_000 ? run + 1 : 1;
      waterStreak = Math.max(waterStreak, run);
    }
    const bestWater = waterDays.reduce<(typeof waterDays)[number] | null>(
      (best, entry) =>
        !best || entry.volumeMl! > best.volumeMl! ? entry : best,
      null,
    );
    const highlight =
      waterStreak >= 3
        ? `✨ Destaque: ${format(waterStreak)} dias seguidos registrando sua água 🔥`
        : mealDays && mealDays >= 4
          ? `✨ Destaque: você registrou refeições em ${format(mealDays)} dias da semana — constância é o que faz diferença.`
          : bestWater && waterDays.length >= 2
            ? `✨ Destaque: seu melhor dia de água foi ${day(bestWater.date).toLocaleDateString('pt-BR', { timeZone: 'UTC', weekday: 'long' })}, com ${liters(bestWater.volumeMl!)}.`
            : !premium &&
                snapshot.previous?.meals &&
                snapshot.meals > snapshot.previous.meals
              ? `✨ Destaque: ${format(snapshot.meals)} refeições registradas, contra ${format(snapshot.previous.meals)} na semana passada 👏`
              : snapshot.confirmedWorkoutReports
                ? `✨ Destaque: ${plural(snapshot.confirmedWorkoutReports, 'treino concluído', 'treinos concluídos')} nesta semana.`
                : snapshot.meals
                  ? `✨ Destaque: ${plural(snapshot.meals, 'refeição compartilhada', 'refeições compartilhadas')} para acompanharmos juntos.`
                  : waterDays.length
                    ? '✨ Destaque: você acompanhou sua água nesta semana.'
                    : null;
    lines.push('');
    if (highlight) lines.push(highlight);
    lines.push(
      empty
        ? 'Semana sem registros? Sem problema — ausência de registro não significa falta de cuidado. Na próxima, me manda uma foto do prato ou quanto de água bebeu e eu acompanho com você. 💚'
        : 'Na próxima semana, continue me mandando suas refeições e sua água — cada registro deixa seu acompanhamento mais certeiro. Sem culpa, um dia de cada vez. 💚',
    );
    return lines.join('\n');
  }
}
