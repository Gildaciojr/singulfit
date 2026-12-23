import { declaredWorkoutProfileFacts } from './workout-declared-profile-facts';
import {
  interpretRequestFacts,
  type RequestFactClause,
} from '../../context/profile-acquisition/request-fact-interpretation';
import { workoutEquipmentBaseline } from './workout-equipment-defaults';
import {
  deterministicWorkoutModality,
  currentWorkoutModality,
  legacyWorkoutModality,
  selfWorkoutEvidenceSpans,
  runningTransitionPermission,
  type WorkoutModalityResolution,
} from './workout-modality-resolution.service';
import {
  BadRequestException,
  Injectable,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { CurrentWorkoutPlanReaderService } from './current-workout-plan-reader.service';
import { isFullPlanReplacementRequest } from '../../conversation/understanding/full-plan-replacement.policy';
import { CoachProfileSnapshotBuilder } from '../../context/coach-profile-snapshot.builder';
import type {
  CoachProfileDatum,
  CoachProfileSnapshot,
} from '../../context/coach-profile-snapshot.contract';
import {
  CONVERSATION_GOAL,
  CONVERSATION_RECOGNIZED_INTENT,
  type ConversationGoalDecision,
} from '../../context/conversation-goal-planner.contract';
import { PrismaService } from '../../prisma/prisma.service';
import {
  WORKOUT_ARTIFACT_TYPE,
  WORKOUT_MODALITY,
  type WorkoutModality,
  type WorkoutSafetyFlag,
} from './workout-planning-artifact.contract';
import type {
  WorkoutEquipment,
  WorkoutExperienceLevel,
  WorkoutMovementConstraint,
  WorkoutMuscleFocus,
  WorkoutObjective,
  WorkoutPlanningValue,
  WorkoutProgressEvidence,
  WorkoutRecognizedContext,
} from './workout-planning-context.contract';
import type { GenerateWorkoutPlanV2Input } from './workout-planning-generation.contract';
import type { WorkoutPlanV2 } from './workout-plan-v2.contract';

export interface GenerateWorkoutPlanV2InputSource {
  readonly userId: string;
  readonly profileId?: string;
  readonly decision?: ConversationGoalDecision;
  readonly recognizedContext?: WorkoutRecognizedContext;
  readonly declaredContext?: WorkoutRecognizedContext;
  readonly snapshot?: CoachProfileSnapshot;
  readonly referenceDate: Date;
  readonly currentMessage?: string;
  readonly requestId?: string;
  readonly progressEvidence?: readonly WorkoutProgressEvidence[];
  readonly previousPlan?: WorkoutPlanV2;
}

export interface BuiltWorkoutPlanV2Input {
  readonly generationInput: GenerateWorkoutPlanV2Input;
  readonly profileId: string;
}

export class WorkoutModalityQuestion extends BadRequestException {
  constructor() {
    super('Qual modalidade de treino voc� prefere?');
  }
}

@Injectable()
export class GenerateWorkoutPlanV2InputBuilder {
  constructor(
    private readonly snapshotBuilder: CoachProfileSnapshotBuilder,
    private readonly prisma: PrismaService,
    @Optional()
    private readonly previousPlanReader?: CurrentWorkoutPlanReaderService,
  ) {}

  async build(
    source: GenerateWorkoutPlanV2InputSource,
  ): Promise<BuiltWorkoutPlanV2Input> {
    const [snapshot, profileId] = await Promise.all([
      source.snapshot ??
        this.snapshotBuilder.build(source.userId, source.referenceDate),
      source.profileId
        ? Promise.resolve(source.profileId)
        : this.profileId(source.userId),
    ]);
    const decision = this.generationDecision(source.decision, snapshot);
    const history = await this.history(source, profileId);
    const structured = source.recognizedContext?.modality;
    const permission = runningTransitionPermission(source.currentMessage ?? '');
    const supplied: WorkoutModalityResolution | undefined =
      source.decision?.workoutModalityResolution ??
      source.recognizedContext?.modalityResolution ??
      (structured?.status === 'CONFIRMED' &&
      !source.recognizedContext?.mutation?.inheritedProfileFields?.includes(
        'modality',
      )
        ? {
            modality: structured.value,
            confidence: 'HIGH',
            source: 'DETERMINISTIC',
            action: 'PLAN_REQUEST',
            runningTransitionPermission: permission,
            runningTransitionAuthorized:
              structured.value === 'WALKING' && permission === 'ALLOW',
          }
        : undefined);
    const currentRecognizedContext = this.recognizedContext(
      source.recognizedContext,
      snapshot,
      source.declaredContext?.modalityResolution
        ? source.declaredContext
        : {
            ...source.declaredContext,
            ...Object.fromEntries(
              Object.entries(
                await this.resolveDeclaredContext(
                  source.currentMessage,
                  supplied,
                ),
              ).filter(([, value]) => value !== undefined),
            ),
          },
    );
    const recognizedContext = source.requestId
      ? Object.freeze({
          ...currentRecognizedContext,
          experienceScopePolicy: 'MODALITY_V1' as const,
        })
      : currentRecognizedContext;
    const historicalResolution =
      source.declaredContext?.modalityResolution ??
      supplied ??
      legacyWorkoutModality(source.currentMessage ?? '');
    const currentResolution = recognizedContext.modalityResolution;
    // Owned operations use their request identity, never legacyPrepared or its
    // content hash. An input rejected by the historical ambiguity gate could
    // not have admitted a legacy job with that same unresolved input. Omit only
    // this unused projection; explicit legacy reads and unowned replay still
    // run the original gate, and all other errors remain visible.
    const unusedHistoricalAmbiguity =
      Boolean(source.requestId) &&
      historicalResolution.action === 'AMBIGUOUS' &&
      recognizedContext.modality?.status === 'CONFIRMED' &&
      currentResolution?.modality === recognizedContext.modality.value &&
      (currentResolution.action === 'PLAN_REQUEST' ||
        currentResolution.action === 'MODALITY_CHANGE');
    let legacyV9RecognizedContext: WorkoutRecognizedContext | undefined;
    if (!unusedHistoricalAmbiguity) {
      const legacyDeclared = {
        ...source.declaredContext,
        ...(await this.resolveDeclaredContext(
          source.currentMessage,
          source.declaredContext?.modalityResolution ?? supplied,
          true,
        )),
      };
      delete legacyDeclared.scheduledTrainingDays;
      const legacyCurrent = source.recognizedContext
        ? { ...source.recognizedContext }
        : undefined;
      if (legacyCurrent) delete legacyCurrent.scheduledTrainingDays;
      legacyV9RecognizedContext = this.recognizedContext(
        legacyCurrent,
        snapshot,
        legacyDeclared,
      );
    }

    return Object.freeze({
      profileId,
      generationInput: Object.freeze({
        currentRequest: Object.freeze({
          text: source.currentMessage ?? '',
          ...(source.requestId ? { requestId: source.requestId } : {}),
        }),
        userId: source.userId,
        legacyV9RecognizedContext:
          legacyV9RecognizedContext?.purpose === 'REPLACEMENT' &&
          !history.previousPlan
            ? { ...legacyV9RecognizedContext, purpose: 'CREATION' as const }
            : legacyV9RecognizedContext,
        decision,
        recognizedContext:
          recognizedContext.purpose === 'REPLACEMENT' && !history.previousPlan
            ? Object.freeze({
                ...recognizedContext,
                purpose: 'CREATION' as const,
              })
            : recognizedContext,
        snapshot,
        referenceDate: source.referenceDate,
        progressEvidence: history.progressEvidence,
        previousPlan: history.previousPlan,
      }),
    });
  }

  recognizeDeclaredContext(
    message: string | undefined,
  ): WorkoutRecognizedContext {
    return this.declaredContext(message);
  }

  async resolveDeclaredContext(
    message: string | undefined,
    supplied?: WorkoutModalityResolution,
    legacyV9 = false,
  ): Promise<WorkoutRecognizedContext> {
    if (!message && !supplied)
      return this.declaredContext(message, undefined, legacyV9);
    const resolution =
      supplied ??
      (legacyV9
        ? legacyWorkoutModality(message ?? '')
        : currentWorkoutModality(message ?? ''));
    const declared = await Promise.resolve(
      this.declaredContext(message, resolution, legacyV9),
    );
    if (resolution.action === 'AMBIGUOUS')
      throw new BadRequestException('Qual modalidade de treino você prefere?');
    if (!resolution.modality) {
      if (declared.modality)
        throw new BadRequestException(
          'Qual modalidade você quer usar neste treino?',
        );
      return {
        ...declared,
        runningTransitionPermission: resolution.runningTransitionPermission,
        runningTransitionAuthorized: false,
      };
    }
    return {
      ...declared,
      modality: { status: 'CONFIRMED', value: resolution.modality },
      modalityResolution: resolution,
      runningTransitionPermission: resolution.runningTransitionPermission,
      runningTransitionAuthorized: resolution.runningTransitionAuthorized,
    };
  }

  private async history(
    source: GenerateWorkoutPlanV2InputSource,
    profileId: string,
  ): Promise<
    Pick<GenerateWorkoutPlanV2Input, 'previousPlan' | 'progressEvidence'>
  > {
    if (!this.previousPlanReader) {
      if (source.previousPlan || source.progressEvidence?.length)
        throw new BadRequestException(
          'Histórico Workout sem reader de ownership',
        );
      return {};
    }
    const cutoff = new Date(
      source.referenceDate.getTime() - 56 * 24 * 60 * 60 * 1000,
    );
    const [previous, observations] = await Promise.all([
      this.previousPlanReader.readPrevious(source.userId, source.referenceDate),
      this.prisma.fitnessCheckIn.findMany({
        where: {
          userId: source.userId,
          profileId,
          profile: { userId: source.userId },
          createdAt: { gte: cutoff, lte: source.referenceDate },
        },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        take: 12,
        select: {
          userId: true,
          profileId: true,
          adherenceScore: true,
          energyLevel: true,
          notes: true,
          createdAt: true,
        },
      }),
    ]);
    const previousPlan =
      previous?.userId === source.userId ? previous.document : undefined;
    if (
      source.previousPlan &&
      (!previousPlan ||
        source.previousPlan.generationMetadata.aiJobId !==
          previousPlan.generationMetadata.aiJobId)
    )
      throw new BadRequestException(
        'Plano anterior Workout não corresponde ao usuário/histórico canônico',
      );
    const progressEvidence = observations
      .filter(
        (item) =>
          item.userId === source.userId &&
          item.profileId === profileId &&
          item.createdAt >= cutoff &&
          item.createdAt <= source.referenceDate &&
          Number.isInteger(item.adherenceScore) &&
          item.adherenceScore >= 0 &&
          item.adherenceScore <= 100,
      )
      .map((item) =>
        Object.freeze({
          source: 'FITNESS_CHECK_IN' as const,
          observedAt: item.createdAt.toISOString(),
          adherenceScore: item.adherenceScore,
          ...(item.energyLevel ? { energyLevel: item.energyLevel } : {}),
          ...(item.notes ? { feedback: item.notes } : {}),
          perceivedEffort: null,
          completedSessions: null,
          expectedSessions: null,
        }),
      )
      .sort((left, right) => left.observedAt.localeCompare(right.observedAt));
    return {
      previousPlan,
      progressEvidence: progressEvidence.length
        ? Object.freeze(progressEvidence)
        : undefined,
    };
  }

  private async profileId(userId: string): Promise<string> {
    const profile = await this.prisma.fitnessProfile.findUnique({
      where: { userId },
      select: { id: true },
    });
    if (!profile) {
      throw new NotFoundException(
        'Complete o perfil fitness antes de gerar um treino',
      );
    }
    return profile.id;
  }

  private generationDecision(
    decision: ConversationGoalDecision | undefined,
    snapshot: CoachProfileSnapshot,
  ): ConversationGoalDecision {
    if (decision) {
      return decision;
    }
    return Object.freeze({
      recognizedIntent: CONVERSATION_RECOGNIZED_INTENT.WORKOUT_PLAN_REQUEST,
      goal: CONVERSATION_GOAL.GENERATE_WORKOUT_PLAN,
      reason: 'WORKOUT_PROFILE_READY' as const,
      targetPlan: 'WORKOUT' as const,
      profileCompletionState: snapshot.completion.overall,
      canExecute: true,
      confidence: 'HIGH' as const,
      selectedProfileField: null,
      metPreconditions: Object.freeze([]),
      missingPreconditions: Object.freeze([]),
      pendingDependencies: Object.freeze([]),
    });
  }

  private recognizedContext(
    current: WorkoutRecognizedContext | undefined,
    snapshot: CoachProfileSnapshot,
    declared: WorkoutRecognizedContext,
  ): WorkoutRecognizedContext {
    // Plan defaults are a fallback, not a new explicit declaration of profile facts.
    if (current?.mutation?.inheritedProfileFields) {
      const profileFields: Readonly<
        Partial<
          Record<
            keyof WorkoutRecognizedContext,
            keyof CoachProfileSnapshot['training']
          >
        >
      > = {
        modality: 'preferredModality',
        objective: 'primaryGoal',
        experience: 'experienceLevel',
        weeklyFrequency: 'weeklyFrequency',
        sessionDurationMinutes: 'sessionDurationMinutes',
        environment: 'environment',
        equipment: 'availableEquipment',
      };
      const omitted = new Set(
        current.mutation.inheritedProfileFields.filter((field) => {
          const profileField = profileFields[field];
          return (
            profileField && snapshot.training[profileField]?.status === 'KNOWN'
          );
        }),
      );
      current = Object.freeze(
        Object.fromEntries(
          Object.entries(current).filter(
            ([field]) => !omitted.has(field as keyof WorkoutRecognizedContext),
          ),
        ),
      );
    }
    const storedEquipment = snapshot.training.availableEquipment;
    const storedEnvironment = snapshot.training.environment;
    const declaredEnvironment =
      declared.environment && 'value' in declared.environment
        ? declared.environment.value
        : undefined;
    const currentEnvironment =
      current?.environment && 'value' in current.environment
        ? current.environment.value
        : undefined;
    const preserveLimitedGym =
      declaredEnvironment === 'FULL_GYM' &&
      ((storedEnvironment &&
        'value' in storedEnvironment &&
        storedEnvironment.value === 'LIMITED_GYM') ||
        currentEnvironment === 'LIMITED_GYM');
    const environmentChanged =
      !preserveLimitedGym &&
      declaredEnvironment !== undefined &&
      declaredEnvironment !==
        (storedEnvironment && 'value' in storedEnvironment
          ? storedEnvironment.value
          : currentEnvironment);
    const equipment =
      declared.equipment?.status === 'INFERRED'
        ? environmentChanged
          ? currentEnvironment === declaredEnvironment
            ? (current?.equipment ?? declared.equipment)
            : declared.equipment
          : (current?.equipment ??
            (preserveLimitedGym ||
            (storedEquipment && storedEquipment.status !== 'UNKNOWN')
              ? undefined
              : declared.equipment))
        : (declared.equipment ?? current?.equipment);
    return this.resolveFrequencyAvailabilityConflict({
      ...current,
      ...Object.fromEntries(
        Object.entries(declared).filter(([, value]) => value !== undefined),
      ),
      factSources: Object.freeze({
        ...current?.factSources,
        ...Object.fromEntries(
          Object.entries(declared).flatMap(([field, value]) =>
            field !== 'equipment' &&
            field !== 'environment' &&
            field !== 'modality' &&
            typeof value === 'object' &&
            value !== null &&
            'status' in value
              ? [
                  [
                    field,
                    value.status === 'INFERRED'
                      ? 'SAFE_INFERENCE'
                      : 'CURRENT_EXPLICIT',
                  ],
                ]
              : [],
          ),
        ),
        modality:
          declared.modalityResolution?.source === 'PROFILE_FALLBACK'
            ? ('CONFIRMED_PROFILE' as const)
            : declared.modality
              ? ('CURRENT_EXPLICIT' as const)
              : current?.modality
                ? (current.factSources?.modality ??
                  ('CURRENT_EXPLICIT' as const))
                : ('CONFIRMED_PROFILE' as const),
        environment: preserveLimitedGym
          ? (current?.factSources?.environment ??
            ('CONFIRMED_PROFILE' as const))
          : declared.environment
            ? ('CURRENT_EXPLICIT' as const)
            : current?.factSources?.environment,
        equipment:
          equipment === declared.equipment && equipment
            ? equipment.status === 'CONFIRMED'
              ? ('CURRENT_EXPLICIT' as const)
              : ('SAFE_INFERENCE' as const)
            : current?.factSources?.equipment,
      }),
      equipment,
      environment: preserveLimitedGym
        ? current?.environment
        : (declared.environment ?? current?.environment),
      artifactType:
        declared.artifactType ??
        current?.artifactType ??
        WORKOUT_ARTIFACT_TYPE.WEEKLY_PLAN,
      modality:
        declared.modality ??
        current?.modality ??
        this.modality(snapshot.training.preferredModality),
      movementConstraints: Object.freeze([
        ...(current?.movementConstraints ?? []),
        ...(declared.movementConstraints ?? []),
      ]),
      safetySignals: Object.freeze([
        ...new Set([
          ...(current?.safetySignals ?? []),
          ...(declared.safetySignals ?? []),
        ]),
      ]),
      purpose: declared.purpose ?? current?.purpose ?? 'CREATION',
      previousPlanPolicy:
        declared.previousPlanPolicy ??
        current?.previousPlanPolicy ??
        'CONTEXT_ONLY',
    });
  }

  private declaredContext(
    message: string | undefined,
    resolution?: WorkoutModalityResolution,
    legacyV9 = false,
  ): WorkoutRecognizedContext {
    if (!message?.trim()) return Object.freeze({});
    const text = this.normalize(message);
    const interpreted = legacyV9 ? undefined : interpretRequestFacts(message);
    const profileFacts =
      interpreted?.facts ?? declaredWorkoutProfileFacts(text);
    const equipmentScope = profileFacts.equipmentScope;
    const modality = resolution
      ? (resolution.modality ?? undefined)
      : this.declaredModality(text);
    const environment = profileFacts.environment;
    const legacyExperience = legacyV9
      ? this.declaredExperience(text)
      : undefined;
    const experience = legacyV9
      ? legacyExperience
        ? Object.freeze({
            status: 'CONFIRMED' as const,
            value: legacyExperience,
          })
        : undefined
      : this.scopedDeclaredExperience(interpreted?.clauses ?? [], modality);
    const objective = this.declaredObjective(text);
    const objectives = this.declaredObjectives(text);
    const muscleFocus = this.declaredMuscleFocus(text);
    const distances = this.runningDistances(text);
    const targetEventDate = this.declaredEventDate(text);
    const days = legacyV9
      ? { available: this.declaredTrainingDays(text) }
      : this.trainingDayClauses(text);
    const availableTrainingDays = days.available;
    const frequency = profileFacts.weeklyFrequency;
    const duration = this.integer(
      text,
      /\b(\d{1,3})\s*(?:minutos?|min)\b/u,
      10,
      240,
    );
    const safetySignals = this.safetySignals(text);
    const movementConstraints = this.movementConstraints(text);

    return this.resolveFrequencyAvailabilityConflict({
      modality: modality
        ? Object.freeze({ status: 'CONFIRMED' as const, value: modality })
        : undefined,
      environment: environment
        ? Object.freeze({ status: 'CONFIRMED' as const, value: environment })
        : undefined,
      previousPlanPolicy:
        /\b(?:completamente diferente|totalmente diferente|do zero)\b/u.test(
          text,
        )
          ? 'REPLACE_FREELY'
          : undefined,
      purpose: isFullPlanReplacementRequest(text) ? 'REPLACEMENT' : undefined,
      experience,
      objective: objective
        ? Object.freeze({ status: 'CONFIRMED' as const, value: objective })
        : undefined,
      secondaryObjectives:
        objectives.length > 1
          ? Object.freeze({
              status: 'CONFIRMED' as const,
              value: Object.freeze(objectives.slice(1)),
            })
          : undefined,
      weeklyFrequency:
        frequency === null
          ? undefined
          : Object.freeze({
              status: 'CONFIRMED' as const,
              value: frequency,
            }),
      sessionDurationMinutes:
        duration === null
          ? undefined
          : Object.freeze({ status: 'CONFIRMED' as const, value: duration }),
      availableTrainingDays,
      ...('scheduled' in days && days.scheduled
        ? { scheduledTrainingDays: days.scheduled }
        : {}),
      equipment:
        this.declaredEquipment(equipmentScope.text) ??
        (equipmentScope.restricted
          ? undefined
          : workoutEquipmentBaseline(environment)),
      muscleFocus:
        muscleFocus.length > 0
          ? Object.freeze({
              status: 'CONFIRMED' as const,
              value: muscleFocus,
            })
          : undefined,
      targetDistanceKm:
        distances.target === null
          ? undefined
          : Object.freeze({
              status: 'CONFIRMED' as const,
              value: distances.target,
            }),
      currentRunningDistanceKm:
        distances.current === null
          ? undefined
          : Object.freeze({
              status: 'CONFIRMED' as const,
              value: distances.current,
            }),
      targetEventDate: targetEventDate
        ? Object.freeze({
            status: 'CONFIRMED' as const,
            value: targetEventDate,
          })
        : undefined,
      movementConstraints,
      safetySignals,
    });
  }

  private resolveFrequencyAvailabilityConflict(
    context: WorkoutRecognizedContext,
  ): WorkoutRecognizedContext {
    const frequency = context.weeklyFrequency;
    const days = context.availableTrainingDays;
    if (
      frequency?.status === 'CONFIRMED' &&
      days?.status === 'CONFIRMED' &&
      days.value.length < frequency.value
    ) {
      return Object.freeze({
        ...context,
        weeklyFrequency: Object.freeze({
          status: 'REQUIRES_CONFIRMATION' as const,
          value: frequency.value,
        }),
      });
    }
    return Object.freeze(context);
  }

  private modality(
    datum: CoachProfileDatum<string>,
  ): WorkoutPlanningValue<WorkoutModality> {
    if (!('value' in datum)) return Object.freeze({ status: 'NOT_SET' });
    const value = Object.values(WORKOUT_MODALITY).find(
      (candidate) => candidate === datum.value,
    );
    if (!value) return Object.freeze({ status: 'NOT_SET' });
    return Object.freeze({ status: this.status(datum.status), value });
  }

  private declaredModality(text: string): WorkoutModality | undefined {
    return deterministicWorkoutModality(text);
  }

  private declaredExperience(text: string): WorkoutExperienceLevel | undefined {
    if (/\b(iniciante|comecando|nunca treinei)\b/u.test(text))
      return 'BEGINNER';
    if (/\b(intermediario|intermediaria)\b/u.test(text)) return 'INTERMEDIATE';
    if (/\b(avancado|avancada)\b/u.test(text)) return 'ADVANCED';
    return undefined;
  }

  private scopedDeclaredExperience(
    clauses: readonly RequestFactClause[],
    target: WorkoutModality | undefined,
  ): WorkoutPlanningValue<WorkoutExperienceLevel> | undefined {
    const affirmed = new Set<WorkoutExperienceLevel>();
    const denied = new Set<WorkoutExperienceLevel>();
    let firstMention: WorkoutExperienceLevel | undefined;
    let scope: WorkoutModality | undefined;
    let contradictory = false;
    let uncertainScope = false;
    const evidenceClauses = clauses.map((clause) => ({
      ...clause,
      spans: selfWorkoutEvidenceSpans(clause).map((evidence) => ({
        evidence,
        modality: currentWorkoutModality(evidence.quote).modality ?? undefined,
      })),
    }));
    const mentionedModalities = new Set(
      evidenceClauses.flatMap((clause) =>
        clause.spans.flatMap((span) => (span.modality ? [span.modality] : [])),
      ),
    );
    for (const clause of evidenceClauses) {
      let correction = clause.correction;
      // B3 supplies the evidence and speaker. Coordinated/relative spans can
      // change speaker or modality inside that evidence; they cannot donate a
      // level to a later request for a different activity.
      const clauseModalities = [
        ...new Set(
          clause.spans.flatMap((span) =>
            span.modality ? [span.modality] : [],
          ),
        ),
      ];
      const sharedScope =
        clauseModalities.length === 1 ? clauseModalities[0] : undefined;
      for (const { evidence, modality } of clause.spans) {
        const span = evidence.quote;
        scope = modality ?? sharedScope ?? scope;
        const mentions = [
          ...span.matchAll(
            /\b(?:iniciante|comecando|nunca treinei|intermediari[oa]|avancad[oa])\b/gu,
          ),
        ];
        if (!mentions.length || (target && scope && scope !== target)) continue;
        if (correction || evidence.correction) {
          affirmed.clear();
          denied.clear();
          firstMention = undefined;
          contradictory = false;
          uncertainScope = false;
          correction = false;
        }
        uncertainScope ||= !scope && mentionedModalities.size > 1;
        for (const mention of mentions) {
          const level = this.declaredExperience(mention[0]);
          if (!level) continue;
          firstMention ??= level;
          const before = span.slice(0, mention.index);
          const after = span.slice((mention.index ?? 0) + mention[0].length);
          const negated =
            /\b(?:nao|nem|nunca)\b(?:\s+\w+){0,3}\s*$/u.test(before) ||
            /^\s+(?:nao|nem)\b/u.test(after);
          if (negated) {
            contradictory ||= affirmed.has(level);
            affirmed.delete(level);
            denied.add(level);
          } else {
            contradictory ||= denied.has(level);
            affirmed.add(level);
          }
        }
      }
    }
    if (!firstMention) return undefined;
    const confirmed = [...affirmed];
    return Object.freeze({
      status:
        confirmed.length === 1 && !contradictory && !uncertainScope
          ? 'CONFIRMED'
          : 'REQUIRES_CONFIRMATION',
      // A denied/conflicting value is evidence to clarify, never a confirmed
      // capability or an invitation to fall back to an advanced saved level.
      value: confirmed[0] ?? firstMention,
    });
  }

  private declaredObjective(text: string): WorkoutObjective | undefined {
    if (
      /\b(hipertrofia|ganhar massa|ganho de massa|massa magra|massa muscular)\b/u.test(
        text,
      )
    )
      return 'HYPERTROPHY';
    if (/\b(forca|ficar mais forte)\b/u.test(text)) return 'STRENGTH';
    if (
      /\b(emagrecer|perder peso|perder gordura|reducao de gordura)\b/u.test(
        text,
      )
    )
      return 'WEIGHT_LOSS';
    if (
      /\b(cardio|aerobico|aerobica|condicionamento|comecar a correr)\b/u.test(
        text,
      )
    )
      return 'CONDITIONING';
    if (/\b(mobilidade)\b/u.test(text)) return 'MOBILITY';
    if (/\b(recuperacao ativa)\b/u.test(text)) return 'ACTIVE_RECOVERY';
    if (/\b(saude|qualidade de vida|bem-estar|bem estar)\b/u.test(text))
      return 'GENERAL_HEALTH';
    return this.runningDistances(text).target === null
      ? undefined
      : 'COMPLETE_DISTANCE';
  }

  private declaredObjectives(text: string): readonly WorkoutObjective[] {
    const objectives: WorkoutObjective[] = [];
    const add = (objective: WorkoutObjective): void => {
      if (!objectives.includes(objective)) objectives.push(objective);
    };
    if (
      /\b(hipertrofia|ganhar massa|ganho de massa|massa magra|massa muscular)\b/u.test(
        text,
      )
    )
      add('HYPERTROPHY');
    if (
      /\b(emagrecer|perder peso|perder gordura|reducao de gordura)\b/u.test(
        text,
      )
    )
      add('WEIGHT_LOSS');
    if (/\b(forca|ficar mais forte)\b/u.test(text)) add('STRENGTH');
    if (/\b(condicionamento|melhorar o cardio)\b/u.test(text))
      add('CONDITIONING');
    if (/\brecuperacao ativa\b/u.test(text)) add('ACTIVE_RECOVERY');
    if (/\b(saude|qualidade de vida|bem-estar|bem estar)\b/u.test(text))
      add('GENERAL_HEALTH');
    return Object.freeze(objectives);
  }

  private trainingDayClauses(text: string): {
    available?: WorkoutPlanningValue<readonly string[]>;
    scheduled?: readonly string[];
  } {
    const labels = [
      'segunda',
      'terca',
      'quarta',
      'quinta',
      'sexta',
      'sabado',
      'domingo',
    ];
    const days = [
      'MONDAY',
      'TUESDAY',
      'WEDNESDAY',
      'THURSDAY',
      'FRIDAY',
      'SATURDAY',
      'SUNDAY',
    ];
    const available = new Set<string>();
    const scheduled = new Set<string>();
    const denied = new Set<string>();
    let mentioned = false;
    let uncertain = false;
    for (const clause of this.declarationClauses(text)) {
      const found = labels.flatMap((label, index) =>
        new RegExp(`\\b${label}(?:-feira)?\\b`, 'u').test(clause)
          ? [index]
          : [],
      );
      if (!found.length) continue;
      mentioned = true;
      if (
        /\b(talvez|acho que|nao sei se|possivelmente|provavelmente|depende|ou)\b/u.test(
          clause,
        )
      ) {
        uncertain = true;
        continue;
      }
      const range = clause.match(
        /\b(segunda|terca|quarta|quinta|sexta|sabado|domingo)(?:-feira)?\s+(?:a|ate)\s+(segunda|terca|quarta|quinta|sexta|sabado|domingo)\b/u,
      );
      const indexes = range
        ? Array.from(
            {
              length:
                ((labels.indexOf(range[2]) - labels.indexOf(range[1]) + 7) %
                  7) +
                1,
            },
            (_, i) => (labels.indexOf(range[1]) + i) % 7,
          )
        : found;
      if (
        /\b(nao posso|nao consigo|nao treino|indisponivel|sem disponibilidade|menos|exceto)\b/u.test(
          clause,
        )
      ) {
        indexes.forEach((i) => denied.add(days[i]));
        continue;
      }
      const options =
        /\b(posso|consigo|disponivel|disponibilidade|da para)\b/u.test(clause);
      const prescription = /\b(quero|queria|monte|crie|treino|treinar)\b/u.test(
        clause,
      );
      if (!options && !prescription) {
        uncertain = true;
        continue;
      }
      indexes.forEach((i) => (options ? available : scheduled).add(days[i]));
    }
    const prescribed = days.filter(
      (day) => scheduled.has(day) && !denied.has(day),
    );
    const options = days.filter(
      (day) => available.has(day) && !denied.has(day),
    );
    const value = prescribed.length ? prescribed : options;
    return {
      available: value.length
        ? { status: 'CONFIRMED', value: Object.freeze(value) }
        : mentioned || uncertain
          ? { status: 'REQUIRES_CONFIRMATION', value: [] }
          : undefined,
      ...(prescribed.length ? { scheduled: Object.freeze(prescribed) } : {}),
    };
  }

  /** Historical V9 recognition, retained solely for persisted operation identity. */
  private declaredTrainingDays(
    text: string,
  ): WorkoutPlanningValue<readonly string[]> | undefined {
    const weekdays: Array<readonly [string, RegExp]> = [
      ['MONDAY', /\bsegunda(?:-feira)?\b/u],
      ['TUESDAY', /\bterca(?:-feira)?\b/u],
      ['WEDNESDAY', /\bquarta(?:-feira)?\b/u],
      ['THURSDAY', /\bquinta(?:-feira)?\b/u],
      ['FRIDAY', /\bsexta(?:-feira)?\b/u],
      ['SATURDAY', /\bsabado\b/u],
      ['SUNDAY', /\bdomingo\b/u],
    ];
    const positive = new Set<string>();
    const denied = new Set<string>();
    let mentioned = false;
    for (const clause of this.declarationClauses(text)) {
      const uncertain =
        /\b(talvez|acho que|nao sei se|possivelmente|provavelmente|depende|ou)\b/u.test(
          clause,
        );
      const negative =
        /\b(nao posso|nao consigo|nao treino|indisponivel|sem disponibilidade|menos|exceto)\b/u.test(
          clause,
        );
      const available =
        /\b(posso|consigo treinar|treino|disponivel|tenho disponibilidade|da para treinar)\b/u.test(
          clause,
        );
      for (const [weekday, pattern] of weekdays) {
        if (!pattern.test(clause)) continue;
        mentioned = true;
        if (negative) denied.add(weekday);
        else if (available && !uncertain) positive.add(weekday);
      }
    }
    const values = weekdays
      .map(([weekday]) => weekday)
      .filter((weekday) => positive.has(weekday) && !denied.has(weekday));
    if (values.length > 0) {
      return Object.freeze({
        status: 'CONFIRMED' as const,
        value: Object.freeze(values),
      });
    }
    return mentioned
      ? Object.freeze({
          status: 'REQUIRES_CONFIRMATION' as const,
          value: Object.freeze([]),
        })
      : undefined;
  }

  private declaredEquipment(
    text: string,
  ): WorkoutPlanningValue<readonly WorkoutEquipment[]> | undefined {
    const terms: Array<readonly [WorkoutEquipment, RegExp]> = [
      ['DUMBBELL', /\b(halteres?|dumbbells?)\b/u],
      [
        'RESISTANCE_BAND',
        /\b(elasticos?|faixas? elasticas?|resistance bands?)\b/u,
      ],
      ['KETTLEBELL', /\bkettlebell\b/u],
      ['PULL_UP_BAR', /\bbarra fixa\b/u],
      ['BARBELL', /\bbarra(?! fixa)(?: olimpica)?\b/u],
      ['MACHINE', /\b(maquinas?|aparelhos?)\b/u],
      ['CABLE', /\b(cabos?|polia)\b/u],
      ['BENCH', /\bbanco\b/u],
      ['BODYWEIGHT', /\b(peso corporal|sem carga)\b/u],
      ['TREADMILL', /\besteira\b/u],
      ['ROW_ERGOMETER', /\b(remo|ergometro)\b/u],
    ];
    const positive = new Set<WorkoutEquipment>();
    const denied = new Set<WorkoutEquipment>();
    const noEquipment =
      /\b(?:sem (?:equipamentos?|aparelhos?)|(?:nao tenho )?nenhum (?:equipamento|aparelho)|nao tenho aparelhos?(?: de academia)?)\b/u.test(
        text,
      );
    let mentioned = false;
    for (const clause of this.declarationClauses(text)) {
      const uncertain =
        /\b(talvez|acho que|nao sei se|possivelmente|provavelmente)\b/u.test(
          clause,
        );
      const negative =
        /\b(nao tenho|nao tem|nao uso|nao ha|indisponivel|sem|falta)\b/u.test(
          clause,
        );
      const available =
        /\b(tenho|temos|uso|utilizo|com|disponivel|disponiveis|acesso a|conto com|so)\b/u.test(
          clause,
        );
      for (const [equipment, pattern] of terms) {
        if (!pattern.test(clause)) continue;
        mentioned = true;
        if (negative) denied.add(equipment);
        else if (available && !uncertain) positive.add(equipment);
      }
    }
    const equipment = terms
      .map(([value]) => value)
      .filter((value) => positive.has(value) && !denied.has(value));
    if (equipment.length === 0) {
      if (noEquipment) {
        return Object.freeze({
          status: 'CONFIRMED' as const,
          value: Object.freeze(['BODYWEIGHT' as const]),
        });
      }
      return mentioned
        ? Object.freeze({
            status: 'REQUIRES_CONFIRMATION' as const,
            value: Object.freeze([]),
          })
        : undefined;
    }
    if (/\b(em casa|casa)\b/u.test(text) && !denied.has('BODYWEIGHT'))
      equipment.push('BODYWEIGHT');
    return Object.freeze({
      status: 'CONFIRMED' as const,
      value: Object.freeze([...new Set(equipment)]),
    });
  }

  private declarationClauses(text: string): readonly string[] {
    return Object.freeze(
      text
        .split(
          /[.;!?]+|\bmas\b|\bporem\b|\be\s+(?=nao\b)|,\s*(?=(?:nao|so(?: tenho)?|tenho|menos|exceto|posso|consigo)\b)|(?=\bmenos\b)|(?=\bexceto\b)|(?=\bsem\b)/u,
        )
        .map((clause) => clause.trim())
        .filter(Boolean),
    );
  }

  private declaredMuscleFocus(text: string): readonly WorkoutMuscleFocus[] {
    const matches: Array<readonly [WorkoutMuscleFocus, RegExp]> = [
      ['CHEST', /\bpeito\b/u],
      ['BACK', /\bcostas\b/u],
      ['SHOULDERS', /\b(ombros?|deltoides?)\b/u],
      ['BICEPS', /\bbiceps\b/u],
      ['TRICEPS', /\btriceps\b/u],
      ['ARMS', /\bbracos?\b/u],
      ['CORE', /\b(core|abdomen|abdominal)\b/u],
      ['GLUTES', /\b(gluteos?|bumbum)\b/u],
      ['QUADRICEPS', /\bquadriceps\b/u],
      ['HAMSTRINGS', /\b(posterior|posteriores da coxa)\b/u],
      ['CALVES', /\bpanturrilhas?\b/u],
      ['LOWER_BODY', /\b(pernas?|membros inferiores)\b/u],
      [
        'UPPER_BODY',
        /\b(parte superior|tronco superior|membros superiores)\b/u,
      ],
      ['FULL_BODY', /\b(corpo inteiro|full body)\b/u],
    ];
    return Object.freeze(
      matches
        .filter(([, pattern]) => pattern.test(text))
        .map(([focus]) => focus),
    );
  }

  private runningDistances(text: string): {
    readonly current: number | null;
    readonly target: number | null;
  } {
    const current = this.decimal(
      text,
      /\bja corro\s*(\d+(?:[.,]\d+)?)\s*km\b/u,
    );
    const target = this.decimal(
      text,
      /\b(?:chegar a|prova de|preparar para|correr)\s*(\d+(?:[.,]\d+)?)\s*km\b/u,
    );
    return Object.freeze({ current, target });
  }

  private declaredEventDate(text: string): string | null {
    const iso = /\b(20\d{2})-(0[1-9]|1[0-2])-([0-2]\d|3[01])\b/u.exec(text);
    const brazilian =
      /\b(?:prova|evento)?\s*(?:em|no dia|dia)?\s*([0-2]?\d|3[01])[/-](0?\d|1[0-2])[/-](20\d{2})\b/u.exec(
        text,
      );
    const year = Number(iso?.[1] ?? brazilian?.[3]);
    const month = Number(iso?.[2] ?? brazilian?.[2]);
    const day = Number(iso?.[3] ?? brazilian?.[1]);
    if (!year || !month || !day) return null;
    const value = new Date(Date.UTC(year, month - 1, day));
    return value.getUTCFullYear() === year &&
      value.getUTCMonth() === month - 1 &&
      value.getUTCDate() === day
      ? `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`
      : null;
  }

  private decimal(text: string, pattern: RegExp): number | null {
    const raw = pattern.exec(text)?.[1];
    if (!raw) return null;
    const value = Number.parseFloat(raw.replace(',', '.'));
    return value > 0 && value <= 500 ? value : null;
  }

  private reportsPain(text: string): boolean {
    if (/\b(dor|doendo)\b/u.test(text)) return true;
    return /\bdoi\b/u.test(
      text.replace(/\b(?:nao|nem)\s+(?:me\s+)?doi\b/gu, ''),
    );
  }

  private safetySignals(text: string): readonly WorkoutSafetyFlag[] {
    const flags: WorkoutSafetyFlag[] = [];
    if (this.reportsPain(text)) flags.push('ACUTE_PAIN');
    if (/\bfebre\b/u.test(text)) flags.push('FEVER');
    if (/\b(mal estar|muito mal|indisposto|indisposta)\b/u.test(text))
      flags.push('SIGNIFICANT_MALAISE');
    if (/\b(nao consigo me mexer|incapaz|incapacidade)\b/u.test(text))
      flags.push('REPORTED_INCAPACITY');
    if (/\b(ate desmaiar|sem descanso|treino extremo)\b/u.test(text))
      flags.push('EXTREME_REQUEST');
    if (/\b(reabilitacao|fisioterapia)\b/u.test(text))
      flags.push('REHABILITATION_REQUEST');
    if (/\b(lesao|lesionei|machuquei)\b/u.test(text))
      flags.push('RECENT_INJURY');
    if (/\b(condicao medica|restricao medica)\b/u.test(text))
      flags.push('CLINICAL_CONTEXT');
    return Object.freeze(flags);
  }

  private movementConstraints(
    text: string,
  ): readonly WorkoutMovementConstraint[] {
    if (
      !this.reportsPain(text) &&
      !/\b(limitacao|lesao|machuquei)\b/u.test(text)
    ) {
      return Object.freeze([]);
    }
    const area = [
      ['joelho', 'KNEE_LOAD'],
      ['ombro', 'OVERHEAD'],
      ['coluna', 'SPINAL_LOAD'],
      ['lombar', 'SPINAL_LOAD'],
    ].find(([label]) => text.includes(label));
    if (!area) return Object.freeze([]);
    return Object.freeze([
      Object.freeze({
        label: area[0],
        code: area[1] as WorkoutMovementConstraint['code'],
        status: 'REQUIRES_CONFIRMATION' as const,
      }),
    ]);
  }

  private integer(
    text: string,
    pattern: RegExp,
    minimum: number,
    maximum: number,
  ): number | null {
    const raw = pattern.exec(text)?.[1];
    if (!raw) return null;
    const value = Number.parseInt(raw, 10);
    return value >= minimum && value <= maximum ? value : null;
  }

  private status(
    status: 'KNOWN' | 'INFERRED' | 'REQUIRES_CONFIRMATION',
  ): 'CONFIRMED' | 'INFERRED' | 'REQUIRES_CONFIRMATION' {
    return status === 'KNOWN'
      ? 'CONFIRMED'
      : status === 'INFERRED'
        ? 'INFERRED'
        : 'REQUIRES_CONFIRMATION';
  }

  private normalize(value: string): string {
    return value
      .normalize('NFD')
      .replace(/\p{Diacritic}/gu, '')
      .toLocaleLowerCase('pt-BR')
      .replace(/\s+/g, ' ')
      .trim();
  }
}
