import {
  datedModalityLabels,
  type DatedWorkoutSession,
} from './dated-workout-sessions';
import { Injectable } from '@nestjs/common';
import { presentWorkoutMetric } from './workout-prescription.policy';
import {
  projectWorkoutActivity,
  projectWorkoutHeading,
  projectWorkoutProgression,
} from './workout-public-projection';
import {
  workoutCandidatePublicTextIssues,
  workoutPublicTextIssues,
  type WorkoutPublicTextConstraints,
} from './workout-public-text.policy';
import type {
  WorkoutActivityV2,
  WorkoutBlockV2,
  WorkoutPlanV2,
  WorkoutSessionV2,
  WorkoutMetricPrescription,
} from './workout-plan-v2.contract';
import type {
  WorkoutEnvironment,
  WorkoutObjective,
} from './workout-planning-context.contract';
import type { WorkoutModality } from './workout-planning-artifact.contract';
import { ConversationPublicAnswerBoundaryService } from '../../conversation/runtime/conversation-public-answer-boundary.service';

/** Day separator shared with the WhatsApp chunker's day-level split pattern. */
const DAY_SEPARATOR = '━━━━━━━━━━━━━━';
const DAYS: Readonly<Record<string, string>> = {
  MONDAY: 'Segunda',
  TUESDAY: 'Terça',
  WEDNESDAY: 'Quarta',
  THURSDAY: 'Quinta',
  FRIDAY: 'Sexta',
  SATURDAY: 'Sábado',
  SUNDAY: 'Domingo',
};
const SHORT_DAYS: Readonly<Record<string, string>> = {
  MONDAY: 'seg',
  TUESDAY: 'ter',
  WEDNESDAY: 'qua',
  THURSDAY: 'qui',
  FRIDAY: 'sex',
  SATURDAY: 'sáb',
  SUNDAY: 'dom',
};
/** Preparation and recovery read as a compact checklist, not as workouts. */
const COMPACT_BLOCKS: ReadonlySet<string> = new Set([
  'WARM_UP',
  'COOLDOWN',
  'RECOVERY',
]);
const BLOCK_LABELS: Readonly<Record<string, string>> = {
  WARM_UP: '🔥 *Aquecimento*',
  MOBILITY: '🧩 *Mobilidade*',
  STRENGTH: '💪 *Força*',
  HYPERTROPHY: '💪 *Acessórios*',
  CORE: '🧱 *Core*',
  ENDURANCE: '🏃 *Parte principal*',
  CONDITIONING: '🏃 *Condicionamento*',
  TECHNIQUE: '🧩 *Técnica*',
  GYMNASTICS: '🧩 *Ginástica*',
  WEIGHTLIFTING: '🏋️ *Levantamento olímpico — técnica*',
  RECOVERY: '🧘 *Recuperação*',
  COOLDOWN: '🧘 *Volta à calma*',
};
const CIRCUIT_FORMATS: ReadonlySet<string> = new Set([
  'ROUNDS',
  'FOR_TIME',
  'AMRAP',
  'EMOM',
  'CHIPPER',
  'CONTINUOUS',
]);
const FREQUENCY_PROPOSAL_PREFIX = 'Frequência proposta:';

/** Compact, human clock: 45s, 1min30, 10 min. */
function clock(totalSeconds: number): string {
  const seconds = Math.max(0, Math.round(totalSeconds));
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  const remainder = seconds % 60;
  return remainder
    ? `${minutes}min${String(remainder).padStart(2, '0')}`
    : `${minutes} min`;
}

function activitySeconds(activity: WorkoutActivityV2): number {
  if (activity.kind === 'TIMED') return activity.durationSeconds;
  if (activity.kind === 'ENDURANCE') return activity.durationMinutes * 60;
  if (activity.kind === 'MOBILITY')
    return activity.durationSeconds ?? activity.holdSeconds ?? 0;
  return 0;
}

@Injectable()
export class WorkoutPlanV2Formatter {
  private readonly publicBoundary =
    new ConversationPublicAnswerBoundaryService();

  format(
    plan: WorkoutPlanV2,
    context: {
      readonly preferredName?: string | null;
      readonly weekdays?: readonly (string | null)[];
    } = {},
  ): readonly string[] {
    if (workoutCandidatePublicTextIssues(plan, plan.strategy).length)
      return Object.freeze([
        'Não consegui apresentar esse treino com segurança. Peça uma nova orientação.',
      ]);
    // An unsafe name is omitted, never replaced by a fallback sentence.
    const name = context.preferredName
      ? this.publicBoundary.projectStructuredText(context.preferredName)
      : null;
    const heading =
      this.publicBoundary.projectStructuredText(plan.title) === null
        ? ''
        : projectWorkoutHeading(plan.title, '');
    const title = `*Seu treino da semana${name ? `, ${name}` : ''}* 💪${heading ? `\n_${heading}_` : ''}`;
    const days = (context.weekdays ?? [])
      .map((day) => (day ? SHORT_DAYS[day] : undefined))
      .filter((day): day is string => Boolean(day));
    const durations = plan.sessions.map((session) =>
      Number.isFinite(session.estimatedDurationMinutes) &&
      session.estimatedDurationMinutes > 0
        ? clock(session.estimatedDurationMinutes * 60)
        : null,
    );
    const durationSummary = durations.every(
      (duration) => duration === durations[0],
    )
      ? durations[0] && `~${durations[0]} por sessão`
      : durations
          .map(
            (duration, index) =>
              duration && `Sessão ${index + 1}: ~${duration}`,
          )
          .filter(Boolean)
          .join(' · ');
    const objectives = [
      plan.objective,
      ...(plan.secondaryObjectives ?? []),
    ].map((objective) => this.objective(objective));
    const summary = [
      plan.strategy.datedSessions?.length
        ? 'Treinos programados'
        : this.place(plan),
      ...(plan.sessions.length
        ? [
            `${plan.sessions.length}x por semana${days.length === plan.sessions.length ? ` (${days.join(', ')})` : ''}`,
          ]
        : []),
      ...(durationSummary ? [durationSummary] : []),
      `foco em ${objectives.join(' + ')}`,
    ].join(' · ');
    const header = this.publicText(`${title}\n${summary}`);
    if (plan.sessions.length === 0) return Object.freeze([header]);
    const messages: string[] = [header];
    for (const [index, session] of plan.sessions.entries())
      messages.push(
        `${index > 0 ? `${DAY_SEPARATOR}\n\n` : ''}${this.formatSession(
          session,
          ' — ',
          DAYS[context.weekdays?.[index] ?? ''],
          plan.strategy,
          plan.strategy.datedSessions?.[session.sequence - 1],
        )}`,
      );
    const progression = [
      ...new Set(
        plan.progression.flatMap((rule) => {
          const text = projectWorkoutProgression(rule, plan.strategy);
          return text ? [text] : [];
        }),
      ),
    ];
    messages.push(
      this.publicText(
        [
          ...(progression.length
            ? [
                `📈 *Como evoluir*\n${progression.map((text) => `• ${text}`).join('\n')}`,
              ]
            : []),
          this.closing(plan),
        ].join('\n\n'),
      ),
    );
    return Object.freeze(messages);
  }

  formatSession(
    session: WorkoutSessionV2,
    separator = ' — ',
    weekday?: string,
    constraints?: WorkoutPublicTextConstraints,
    dated?: DatedWorkoutSession,
  ): string {
    const boundary = constraints ?? {
      authorizedEquipment: [
        ...new Set(
          session.blocks.flatMap((block) =>
            block.activities.flatMap((activity) => activity.equipment),
          ),
        ),
      ],
      intensityPolicy: {
        exactLoadAllowed: false,
        exactPaceAllowed: false,
        exactPowerAllowed: false,
      },
    };
    if (
      workoutPublicTextIssues(
        [session.label, ...session.blocks.map((block) => block.title)].join(
          '\n',
        ),
        boundary,
        session.sessionKey,
      ).length
    )
      return 'Não consegui apresentar essa sessão com segurança.';
    const focus = dated
      ? [
          dated.date.split('-').reverse().join('/'),
          datedModalityLabels[dated.modality],
        ].join(' — ')
      : this.publicHeading(session.label, '', session.sequence);
    const minutes =
      session.estimatedDurationMinutes > 0
        ? clock(session.estimatedDurationMinutes * 60)
        : null;
    const heading = this.publicText(
      `📅 *${weekday ?? `Sessão ${session.sequence}`}*${focus ? `${separator}${focus}` : ''}${minutes ? ` · ~${minutes}` : ''}`,
    );
    let ordinal = 0;
    const blocks = session.blocks
      .filter((block) => block.activities.length > 0)
      .map((block) =>
        COMPACT_BLOCKS.has(block.type)
          ? this.compactBlock(block, boundary)
          : this.mainBlock(block, boundary, () => ++ordinal),
      );
    const rhythm = this.rhythm(session);
    return [heading, ...blocks, ...(rhythm ? [rhythm] : [])].join('\n\n');
  }

  formatActivity(
    activity: WorkoutActivityV2,
    ordinal?: number,
    constraints?: WorkoutPublicTextConstraints,
    inCircuit = false,
  ): string {
    const boundary = constraints ?? {
      authorizedEquipment: activity.equipment,
      intensityPolicy: {
        exactLoadAllowed: false,
        exactPaceAllowed: false,
        exactPowerAllowed: false,
      },
    };
    if (
      activity.equipment.some(
        (equipment) => !boundary.authorizedEquipment.includes(equipment),
      )
    )
      return 'Não consegui apresentar essa atividade com segurança.';
    const projected = projectWorkoutActivity(activity);
    const presentationUnsafe = [
      activity.name,
      activity.instruction,
      ...activity.alerts,
    ].some((text) => this.publicBoundary.projectStructuredText(text) === null);
    const effort = activity.prescription?.effort;
    return this.publicText(
      [
        `*${ordinal === undefined ? '' : `${ordinal}. `}${projected.displayName}*\n${this.dose(activity, projected.repetitions, inCircuit)}`,
        ...(activity.prescription?.load
          ? [this.metricLine(activity.prescription.load)]
          : []),
        ...(activity.prescription?.enduranceMetrics.map((metric) =>
          this.metricLine(metric),
        ) ?? []),
        ...(effort?.kind === 'TECHNICAL_FAILURE'
          ? ['• Esforço: até a falha técnica, sem perder a postura']
          : effort?.kind === 'MAXIMUM_TECHNICAL_REPS'
            ? ['• Esforço: máximo de repetições mantendo a técnica']
            : []),
        ...(this.coachingCue(projected.instruction)
          ? [`💡 ${this.coachingCue(projected.instruction)}`]
          : []),
        ...(projected.alerts.length > 0
          ? [`⚠️ ${projected.alerts.join('; ')}`]
          : []),
        ...(presentationUnsafe
          ? [
              'Não consegui apresentar o texto original com segurança; mantive os dados estruturados.',
            ]
          : []),
      ].join('\n'),
    );
  }

  private compactBlock(
    block: WorkoutBlockV2,
    boundary: WorkoutPublicTextConstraints,
  ): string {
    const work = block.work;
    // A single-round continuous clock is just the block's time; any other
    // structured clock (rounds, AMRAP, EMOM...) is a real instruction.
    const structured =
      work && !(work.format === 'CONTINUOUS' && work.rounds === 1)
        ? work
        : null;
    const activities = work
      ? work.movementActivityKeys.flatMap((key) =>
          block.activities.filter((activity) => activity.activityKey === key),
        )
      : block.activities;
    const total = activities.reduce(
      (sum, activity) => sum + activitySeconds(activity),
      0,
    );
    const meta = work
      ? structured
        ? this.workMeta(structured)
        : clock(work.durationSeconds)
      : total
        ? clock(total)
        : '';
    const lines = activities.map((activity) => {
      if (
        activity.equipment.some(
          (equipment) => !boundary.authorizedEquipment.includes(equipment),
        )
      )
        return '• Não consegui apresentar essa atividade com segurança.';
      const projected = projectWorkoutActivity(activity);
      // Endurance mode names ("Caminhada") are structural; in preparation and
      // recovery the verified authored name describes what to actually do.
      const label =
        activity.kind === 'ENDURANCE' && projected.verifiedName
          ? projected.verifiedName
          : projected.displayName;
      const dose = this.compactDose(activity, projected.repetitions);
      const prescription = activity.prescription;
      const effort = this.compactEffort(activity);
      const details = [
        ...(activity.kind === 'STRENGTH' && activity.restSeconds > 0
          ? [`descanso ${clock(activity.restSeconds)}`]
          : []),
        ...(effort ? [effort] : []),
      ];
      const metrics = [
        ...(prescription?.load ? [prescription.load] : []),
        ...(prescription?.enduranceMetrics ?? []),
      ];
      const cue = projected.instruction.trim();
      return [
        `• ${label}${dose ? ` — ${dose}` : ''}${details.length ? ` · ${details.join(' · ')}` : ''}`,
        ...metrics.map((metric) => `  ${this.metricLine(metric)}`),
        ...(cue ? [`  _${this.coachingCue(cue).replace(/_/gu, ' ')}_`] : []),
        ...(projected.alerts.length
          ? [`  ⚠️ ${projected.alerts.join('; ')}`]
          : []),
      ].join('\n');
    });
    return this.publicText(
      [
        `${BLOCK_LABELS[block.type] ?? `*${this.publicHeading(block.title, 'Preparação')}*`}${meta ? ` · ${meta}` : ''}`,
        ...lines,
      ].join('\n'),
    );
  }

  private mainBlock(
    block: WorkoutBlockV2,
    boundary: WorkoutPublicTextConstraints,
    nextOrdinal: () => number,
  ): string {
    const work = block.work;
    const inCircuit = Boolean(work && CIRCUIT_FORMATS.has(work.format));
    const activities = work
      ? work.movementActivityKeys.flatMap((key) =>
          block.activities.filter((activity) => activity.activityKey === key),
        )
      : block.activities;
    const meta = work ? this.workMeta(work) : '';
    return [
      this.publicText(
        `${BLOCK_LABELS[block.type] ?? `💪 *${this.publicHeading(block.title, 'Treino principal')}*`}${meta ? ` · ${meta}` : ''}`,
      ),
      ...activities.map((activity) =>
        this.formatActivity(activity, nextOrdinal(), boundary, inCircuit),
      ),
    ].join('\n\n');
  }

  private workMeta(work: NonNullable<WorkoutBlockV2['work']>): string {
    const rounds = work.rounds;
    switch (work.format) {
      case 'ROUNDS':
        return rounds
          ? `Circuito · ${rounds} ${rounds === 1 ? 'volta' : 'voltas'} · ~${clock(work.durationSeconds)}`
          : `Circuito · ~${clock(work.durationSeconds)}`;
      case 'AMRAP':
        return `AMRAP de ${clock(work.durationSeconds)} — o máximo de voltas com boa técnica`;
      case 'EMOM':
        return `EMOM de ${clock(work.durationSeconds)} — um movimento por minuto, na ordem`;
      case 'FOR_TIME':
        return `Por tempo · limite de ${clock(work.durationSeconds)}${rounds && rounds > 1 ? ` · ${rounds} voltas` : ''}`;
      case 'INTERVAL':
        return `Intervalado${rounds ? ` · ${rounds} ${rounds === 1 ? 'tiro' : 'tiros'}` : ''}${work.intervalSeconds !== null ? ` · ${clock(work.intervalSeconds)} cada` : ''} · ~${clock(work.durationSeconds)}`;
      case 'CHIPPER':
        return `Em sequência · ${clock(work.durationSeconds)}`;
      case 'CONTINUOUS':
        return `Contínuo${rounds && rounds > 1 ? ` · ${rounds} voltas` : ''} · ${clock(work.durationSeconds)}`;
      default:
        return clock(work.durationSeconds);
    }
  }

  private dose(
    activity: WorkoutActivityV2,
    publicRepetitions: string | null,
    inCircuit: boolean,
  ): string {
    const equipment = this.equipment(activity.equipment);
    const extras = (parts: readonly (string | null)[]) =>
      [...parts, equipment].filter(Boolean).join(' · ');
    if (activity.kind === 'STRENGTH') {
      const reps = publicRepetitions ? this.repetitions(publicRepetitions) : '';
      const volume =
        inCircuit && activity.sets === 1
          ? reps || '1 série'
          : `${activity.sets} ${activity.sets === 1 ? 'série' : 'séries'}${reps ? ` × ${reps}` : ''}`;
      const rir =
        activity.prescription?.effort?.kind === 'RIR' &&
        activity.prescription.effort.value !== null
          ? `pare com ~${activity.prescription.effort.value} de sobra`
          : null;
      return extras([
        volume,
        activity.restSeconds > 0
          ? `${inCircuit ? 'pausa' : 'descanso'} ${clock(activity.restSeconds)}`
          : null,
        rir,
      ]);
    }
    if (activity.kind === 'TIMED') {
      const intervals =
        activity.rounds > 1 && activity.workSeconds !== null
          ? `${activity.rounds} × ${clock(activity.workSeconds)}${activity.recoverySeconds !== null ? ` (pausa ${clock(activity.recoverySeconds)})` : ''}`
          : null;
      const incomplete =
        activity.rounds > 1 &&
        (activity.workSeconds === null || activity.recoverySeconds === null);
      return `${extras([
        intervals ??
          (activity.rounds > 1
            ? `${activity.rounds} voltas · ${clock(activity.durationSeconds)} no total`
            : clock(activity.durationSeconds)),
      ])}${incomplete ? '\n⚠️ Prescrição intervalada incompleta: confirme trabalho e recuperação antes de executar.' : ''}`;
    }
    if (activity.kind === 'ENDURANCE')
      return extras([
        clock(activity.durationMinutes * 60),
        activity.distanceKm === null ? null : `${activity.distanceKm} km`,
        this.intensity(activity.intensity),
      ]);
    return (
      extras([
        activity.durationSeconds !== null
          ? clock(activity.durationSeconds)
          : null,
        activity.holdSeconds !== null
          ? `segure ${clock(activity.holdSeconds)} por posição`
          : null,
        publicRepetitions !== null ? this.repetitions(publicRepetitions) : null,
      ]) || 'movimento controlado'
    );
  }

  private compactDose(
    activity: WorkoutActivityV2,
    publicRepetitions: string | null,
  ): string {
    if (activity.kind === 'STRENGTH')
      return publicRepetitions
        ? `${activity.sets > 1 ? `${activity.sets} × ` : ''}${this.repetitions(publicRepetitions)}`
        : '';
    if (activity.kind === 'MOBILITY')
      return [
        ...(activity.durationSeconds !== null
          ? [clock(activity.durationSeconds)]
          : []),
        ...(activity.holdSeconds !== null
          ? [`segure ${clock(activity.holdSeconds)} por posição`]
          : []),
        ...(publicRepetitions ? [this.repetitions(publicRepetitions)] : []),
      ].join(' · ');
    if (activity.kind === 'TIMED' && activity.rounds > 1)
      return activity.workSeconds !== null
        ? `${activity.rounds} × ${clock(activity.workSeconds)}${activity.recoverySeconds !== null ? ` (pausa ${clock(activity.recoverySeconds)})` : ' (confirme a recuperação antes de executar)'}`
        : `${activity.rounds} voltas · ${clock(activity.durationSeconds)} no total (confirme trabalho e recuperação antes de executar)`;
    if (activity.kind === 'ENDURANCE')
      return [
        clock(activity.durationMinutes * 60),
        ...(activity.distanceKm !== null ? [`${activity.distanceKm} km`] : []),
      ].join(' · ');
    const seconds = activitySeconds(activity);
    return seconds ? clock(seconds) : '';
  }

  private compactEffort(activity: WorkoutActivityV2): string | null {
    const effort = activity.prescription?.effort;
    if (!effort) return null;
    if (effort.kind === 'RPE' && effort.value !== null)
      return `esforço ${effort.value}/10`;
    if (effort.kind === 'RIR' && effort.value !== null)
      return `pare com ~${effort.value} de sobra`;
    if (effort.kind === 'TECHNICAL_FAILURE')
      return 'até a falha técnica, sem perder a postura';
    if (effort.kind === 'MAXIMUM_TECHNICAL_REPS')
      return 'máximo de repetições mantendo a técnica';
    return null;
  }

  /** One plain-language effort cue per session instead of RPE jargon. */
  private rhythm(session: WorkoutSessionV2): string | null {
    const main = session.blocks
      .filter((block) => !COMPACT_BLOCKS.has(block.type))
      .flatMap((block) => block.activities);
    const rpe = main.flatMap((activity) =>
      activity.prescription?.effort?.kind === 'RPE' &&
      activity.prescription.effort.value !== null
        ? [activity.prescription.effort.value]
        : [],
    );
    const level = rpe.length
      ? Math.max(...rpe)
      : main.some((a) => 'intensity' in a && a.intensity === 'HIGH')
        ? 8
        : main.some((a) => 'intensity' in a && a.intensity === 'MODERATE')
          ? 6
          : main.length
            ? 3
            : null;
    if (level === null) return null;
    return level <= 3
      ? '_Ritmo: leve — respiração tranquila, dá pra conversar._'
      : level <= 6
        ? '_Ritmo: moderado — dá pra falar frases curtas._'
        : level <= 8
          ? '_Ritmo: forte — só dá pra falar poucas palavras._'
          : '_Ritmo: muito forte — esforço quase máximo, com técnica._';
  }

  private closing(plan: WorkoutPlanV2): string {
    const assumptions: string[] = [];
    if (
      plan.adaptationRules.some((rule) =>
        rule.includes(FREQUENCY_PROPOSAL_PREFIX),
      )
    )
      assumptions.push(`${plan.sessions.length} dias por semana`);
    if (plan.strategy.sessionDurationMinutes.status === 'INFERRED')
      assumptions.push(
        `sessões de até ${plan.strategy.sessionDurationMinutes.value} min`,
      );
    const invite =
      'Quer ajustar dias, tempo ou algum exercício? É só me dizer.';
    return assumptions.length
      ? `Considerei ${assumptions.join(' e ')}. ${invite}`
      : invite;
  }

  private place(plan: WorkoutPlanV2): string {
    const environment =
      plan.strategy.environment.status === 'CONFIRMED'
        ? plan.strategy.environment.value
        : null;
    const where: Partial<Record<WorkoutEnvironment, string>> = {
      FULL_GYM: 'na academia',
      LIMITED_GYM: 'na academia',
      CROSSFIT_BOX: 'no box',
      OUTDOOR: 'ao ar livre',
      STREET: 'na rua',
      ROAD: 'na rua',
      TRACK: 'na pista',
      TRAIL: 'na trilha',
      INDOOR_BIKE: 'na bike indoor',
      OUTDOOR_BIKE: 'de bike ao ar livre',
    };
    if (plan.modality === 'HOME_WORKOUT' || environment === 'HOME')
      return plan.modality === 'HOME_WORKOUT'
        ? 'Em casa'
        : `${this.capitalize(this.modality(plan.modality))} em casa`;
    const label = this.capitalize(this.modality(plan.modality));
    const suffix = environment ? where[environment] : undefined;
    return suffix ? `${label} ${suffix}` : label;
  }

  /** The dose is already shown above; drop a leading sentence that repeats it
   * ("3 séries de 10 a 12 repetições. Agache...") and keep the coaching. */
  private coachingCue(instruction: string): string {
    const text = instruction.trim();
    const withoutDose = text
      .replace(
        /^\d+[^.]*?\b(?:séries?|repetiç\w*|minutos?|segundos?|voltas?|rodadas?)\b[^.]*\.\s+/iu,
        '',
      )
      .trim();
    // Collapse a sentence repeated back-to-back ("Intensidade leve. Intensidade leve.").
    const sentences = (withoutDose || text).split(/(?<=[.!?])\s+/u);
    const unique = sentences.filter(
      (sentence, index) =>
        index === 0 ||
        sentence.trim().toLowerCase() !==
          sentences[index - 1].trim().toLowerCase(),
    );
    return this.capitalize(unique.join(' '));
  }

  private capitalize(text: string): string {
    return text ? `${text[0].toUpperCase()}${text.slice(1)}` : text;
  }

  private repetitions(value: string): string {
    const normalized = value.replace(/(?<=\d)\s*-\s*(?=\d)/gu, '–');
    return /repetiç|reps/iu.test(normalized) ||
      !/^\d+(?:\s*[-–a]\s*\d+)?(?:\s*por (?:lado|perna|braco))?$/iu.test(
        normalized,
      )
      ? normalized
      : normalized.replace(
          /^(\d+(?:\s*[-–a]\s*\d+)?)(\s*por (?:lado|perna|braco))?$/iu,
          (_match: string, count: string, side: string | undefined) =>
            `${count} ${count === '1' ? 'repetição' : 'repetições'}${side ?? ''}`,
        );
  }

  private metricLine(metric: WorkoutMetricPrescription): string {
    const label =
      metric.basis === 'USER_REPORTED'
        ? 'Referência informada por você'
        : metric.basis === 'OBSERVED'
          ? 'Referência registrada'
          : ['LOAD_KG', 'PERCENT_1RM'].includes(metric.kind)
            ? 'Carga sugerida'
            : 'Meta sugerida';
    return `• ${label}: ${presentWorkoutMetric(metric)}`;
  }

  private publicText(text: string): string {
    return (
      this.publicBoundary.projectStructuredText(text) ??
      'Não consegui apresentar esse trecho do treino com segurança. Tente consultar seu treino novamente.'
    );
  }

  private publicHeading(
    text: string,
    fallback: string,
    sequence?: number,
  ): string {
    return this.publicBoundary.projectStructuredText(text) === null
      ? 'Não consegui apresentar esse trecho com segurança.'
      : projectWorkoutHeading(text, fallback, sequence);
  }

  private objective(value: WorkoutObjective): string {
    const labels: Readonly<Record<WorkoutObjective, string>> = {
      WEIGHT_LOSS: 'emagrecer',
      HYPERTROPHY: 'ganhar massa muscular',
      STRENGTH: 'ganhar força',
      CONDITIONING: 'condicionamento',
      GENERAL_HEALTH: 'saúde e bem-estar',
      MOBILITY: 'mobilidade',
      ACTIVE_RECOVERY: 'recuperação ativa',
      COMPLETE_DISTANCE: 'completar sua distância',
    };
    return labels[value];
  }

  private modality(value: WorkoutModality): string {
    const labels: Readonly<Record<WorkoutModality, string>> = {
      GYM_STRENGTH: 'musculação',
      HOME_WORKOUT: 'treino em casa',
      CROSSFIT: 'CrossFit',
      RUNNING: 'corrida',
      CYCLING: 'ciclismo',
      WALKING: 'caminhada',
      FUNCTIONAL: 'treino funcional',
      MOBILITY: 'mobilidade',
      GENERAL_FITNESS: 'condicionamento geral',
      OUTDOOR_WORKOUT: 'treino ao ar livre',
      CALISTHENICS: 'calistenia',
      CARDIO_CONDITIONING: 'condicionamento cardiovascular',
      ACTIVE_RECOVERY: 'recuperação ativa',
    };
    return labels[value];
  }

  /** Bodyweight is the default and is not repeated on every line. */
  private equipment(values: readonly string[]): string | null {
    const labels: Readonly<Record<string, string>> = Object.freeze({
      BARBELL: 'barra',
      DUMBBELL: 'halteres',
      KETTLEBELL: 'kettlebell',
      MACHINE: 'máquina',
      CABLE: 'cabo/crossover',
      BENCH: 'banco',
      PULL_UP_BAR: 'barra fixa',
      RESISTANCE_BAND: 'elástico',
      BIKE: 'bicicleta',
      TREADMILL: 'esteira',
      ROW_ERGOMETER: 'remo ergométrico',
    });
    const shown = values
      .filter((value) => value !== 'BODYWEIGHT')
      .map((value) => labels[value] ?? 'equipamento não confirmado');
    return shown.length ? shown.join(' + ') : null;
  }

  private intensity(value: string): string {
    return value === 'LIGHT'
      ? 'leve'
      : value === 'HIGH'
        ? 'forte'
        : value === 'CONVERSATIONAL'
          ? 'ritmo de conversa'
          : 'moderado';
  }
}
