import {
  Injectable,
  Optional,
  ServiceUnavailableException,
} from '@nestjs/common';
import { canGenerateWorkout } from '../workout/v2/workout-generation-authorization.policy';
import {
  CONVERSATION_GOAL,
  type ConversationGoalDecision,
} from '../context/conversation-goal-planner.contract';
import { DietGeneratorService } from '../diet/diet-generator.service';
import { WorkoutGeneratorService } from '../workout/workout-generator.service';
import type { CoachCommandIntent } from './coach-command.service';
import type {
  CoachPlanningDispatchResult,
  CoachPlanningExecutor,
} from './coach-planning-execution.contract';
import { CoachPlanningBothApplicationExecutorService } from './coach-planning-both-application-executor.service';
import type { GenerateNutritionPlanV2Input } from '../diet/v2/nutrition-planning-generation.contract';
import { NutritionApplicationExecutorService } from '../diet/v2/execution/nutrition-application-executor.service';
import { NutritionPublicResultFormatter } from '../diet/v2/execution/nutrition-public-result.formatter';
import type { PlanningExecutionRouteSelection } from './planning-execution-route-policy.service';
import type { GenerateWorkoutPlanV2Input } from '../workout/v2/workout-planning-generation.contract';
import { WorkoutApplicationExecutorService } from '../workout/v2/execution/workout-application-executor.service';
import { WorkoutPlanV2Formatter } from '../workout/v2/workout-plan-v2.formatter';
import { coachUserFirstName } from '../context/coach-user-name.policy';
import { CurrentWorkoutPlanReaderService } from '../workout/v2/current-workout-plan-reader.service';
import { CurrentNutritionPlanReaderService } from '../diet/current-nutrition-plan-reader.service';
import { CanonicalNutritionPlanPresenterService } from '../diet/canonical-nutrition-plan-presenter.service';

type GeneratedDietPlan = Awaited<ReturnType<DietGeneratorService['generate']>>;
type GeneratedWorkoutPlan = Awaited<
  ReturnType<WorkoutGeneratorService['generate']>
>;

export interface CoachPlanningExecutionDispatchInput {
  readonly userId: string;
  readonly legacyIntent: CoachCommandIntent;
  readonly decision: ConversationGoalDecision | null;
  readonly routeSelection?: PlanningExecutionRouteSelection;
  readonly continuationOperationKey?: string;
  readonly currentMessage?: string;
  readonly referenceDate?: Date;
  readonly workoutV2Response?: string;
  readonly workoutMutationReady?: boolean;
  readonly nutritionV2?: {
    readonly generationInput: GenerateNutritionPlanV2Input;
    readonly profileId: string;
    readonly correlationId: string;
    readonly traceId?: string;
    readonly continuationOperationKey?: string;
  };
  readonly workoutV2?: {
    readonly generationInput: GenerateWorkoutPlanV2Input;
    readonly profileId: string;
    readonly correlationId: string;
    readonly sourceMessageId?: string;
    readonly traceId?: string;
  };
}

@Injectable()
export class CoachPlanningExecutionDispatcherService {
  constructor(
    private readonly dietGenerator: DietGeneratorService,
    private readonly workoutGenerator: WorkoutGeneratorService,
    private readonly bothExecutor: CoachPlanningBothApplicationExecutorService,
    @Optional()
    private readonly nutritionV2Executor?: NutritionApplicationExecutorService,
    @Optional()
    private readonly nutritionV2Formatter?: NutritionPublicResultFormatter,
    @Optional()
    private readonly workoutV2Executor?: WorkoutApplicationExecutorService,
    @Optional()
    private readonly workoutV2Formatter?: WorkoutPlanV2Formatter,
    @Optional()
    private readonly currentWorkoutPlanReader?: CurrentWorkoutPlanReaderService,
    @Optional()
    private readonly currentNutritionPlanReader?: CurrentNutritionPlanReaderService,
    @Optional()
    private readonly currentNutritionPresenter?: CanonicalNutritionPlanPresenterService,
  ) {}

  async dispatch(input: CoachPlanningExecutionDispatchInput): Promise<string> {
    return (await this.dispatchStructured(input)).content;
  }

  async dispatchStructured(
    input: CoachPlanningExecutionDispatchInput,
  ): Promise<CoachPlanningDispatchResult> {
    if (!input.decision) {
      return this.noLegacyGeneration(input.legacyIntent);
    }

    if (
      input.decision.targetPlan === 'DIET' &&
      (input.decision.goal === CONVERSATION_GOAL.SHOW_CURRENT_PLAN ||
        input.decision.goal === CONVERSATION_GOAL.SHOW_PLAN_STATUS)
    ) {
      return this.readCurrentNutrition(input);
    }

    if (input.decision.goal === CONVERSATION_GOAL.GENERATE_COMBINED_PLANS) {
      if (!canGenerateWorkout(input.decision))
        return this.noLegacyGeneration(input.legacyIntent);
      return this.generateCombinedV2(input);
    }

    if (input.routeSelection?.workout === 'V2') {
      if (input.workoutV2Response) {
        return this.result(
          input.workoutV2Response,
          'WORKOUT_V2',
          false,
          'CLARIFICATION',
        );
      }
      if (
        input.decision.goal === CONVERSATION_GOAL.SHOW_CURRENT_PLAN ||
        input.decision.goal === CONVERSATION_GOAL.SHOW_PLAN_STATUS
      ) {
        return this.readCurrentWorkout(input);
      }
      if (canGenerateWorkout(input.decision, input.workoutMutationReady))
        return this.generateWorkoutV2(input);
    }

    switch (input.decision.goal) {
      case CONVERSATION_GOAL.GENERATE_DIET_PLAN:
        return this.generateDietV2(input);
      case CONVERSATION_GOAL.GENERATE_WORKOUT_PLAN:
        if (!canGenerateWorkout(input.decision))
          return this.noLegacyGeneration(input.legacyIntent);
        return this.generateWorkoutV2(input);
      case CONVERSATION_GOAL.ANSWER_MESSAGE:
        return this.noLegacyGeneration(input.legacyIntent);
      case CONVERSATION_GOAL.ASK_PROFILE_INFORMATION:
        return this.result('', 'PROFILE_ACQUISITION', false, 'CLARIFICATION');
      case CONVERSATION_GOAL.UPDATE_WORKOUT_PLAN:
      case CONVERSATION_GOAL.REVIEW_PROGRESS:
      case CONVERSATION_GOAL.SHOW_CURRENT_PLAN:
      case CONVERSATION_GOAL.SHOW_PLAN_STATUS:
      case CONVERSATION_GOAL.GENERAL_GUIDANCE:
      case CONVERSATION_GOAL.UNKNOWN:
        return this.noLegacyGeneration(input.legacyIntent);
      case CONVERSATION_GOAL.UPDATE_DIET_PLAN:
        return this.adaptDiet(input);
      case CONVERSATION_GOAL.REQUEST_CONFIRMATION:
        return this.result(
          'Antes de gerar o plano, preciso confirmar seu objetivo atual. Você quer emagrecer, ganhar massa muscular ou manter seu estado atual?',
          'NO_GENERATION',
          false,
        );
    }

    return this.executeUnsupportedGoal(
      input.decision.goal,
      input.userId,
      input.legacyIntent,
    );
  }

  formatDiet(plan: GeneratedDietPlan): string {
    const meals = plan.meals
      .slice(0, 5)
      .map((meal) => {
        const items = meal.items
          .slice(0, 3)
          .map((item) => `${item.foodName} (${item.quantity})`)
          .join(', ');
        const notes = meal.notes ? ` Observação: ${meal.notes}` : '';

        return `• ${meal.name}: ${items}.${notes}`;
      })
      .join('\n');

    return [
      `🥗 Montei ${plan.title} como uma base prática para ${this.goalLabel(plan.objective)}.`,
      '',
      `Calorias diárias: ${this.formatNumber(plan.dailyCaloriesTarget.toNumber())} kcal`,
      `Macros: ${this.formatNumber(plan.proteinTarget.toNumber())}g proteína, ${this.formatNumber(plan.carbsTarget.toNumber())}g carboidratos, ${this.formatNumber(plan.fatTarget.toNumber())}g gorduras.`,
      '',
      'Estas são as refeições para consultar no dia a dia:',
      meals,
      '',
      'Use este plano como guia inicial. Se quiser, depois posso ajudar a ajustar substituições conforme sua rotina.',
    ].join('\n');
  }

  formatWorkout(plan: GeneratedWorkoutPlan): string {
    const days = plan.days
      .slice(0, 7)
      .map((day) => {
        const exercises = day.exercises
          .slice(0, 4)
          .map((exercise) => exercise.exerciseName)
          .join(', ');

        return `• Dia ${day.dayNumber} - ${day.title}: ${exercises}.`;
      })
      .join('\n');

    return [
      `🏋️ Organizei ${plan.title} para apoiar seu objetivo de ${this.goalLabel(plan.objective)}.`,
      '',
      'Sua divisão semanal ficou assim:',
      days,
      '',
      'Respeite sua técnica, carga atual e recuperação. Se sentir dor fora do normal, pare e procure orientação profissional.',
    ].join('\n');
  }

  private executeLegacyIntent(
    userId: string,
    intent: CoachCommandIntent,
    continuationOperationKey?: string,
  ): Promise<CoachPlanningDispatchResult> {
    void userId;
    void continuationOperationKey;
    return Promise.resolve(this.noLegacyGeneration(intent));
  }

  private noLegacyGeneration(
    intent: CoachCommandIntent,
  ): CoachPlanningDispatchResult {
    const content =
      intent === 'UNKNOWN'
        ? this.unknownIntentMessage()
        : 'Não consegui preparar a geração moderna com segurança agora. Nenhum plano foi criado; tente novamente em instantes.';
    return this.result(content, 'FAILURE_FALLBACK', false);
  }

  private async generateCombinedV2(
    input: CoachPlanningExecutionDispatchInput,
  ): Promise<CoachPlanningDispatchResult> {
    if (
      !input.workoutV2 ||
      !this.workoutV2Executor ||
      !this.workoutV2Formatter
    ) {
      throw new ServiceUnavailableException(
        'Rota Workout V2 selecionada sem infraestrutura executável',
      );
    }
    const preflight = this.workoutV2Executor.preflight(
      input.workoutV2.generationInput,
    );
    if (preflight.kind === 'CLARIFICATION') {
      return this.result(
        this.workoutClarification([
          ...preflight.missingFields,
          ...preflight.confirmationRequiredFields,
        ]),
        'V2_DECOMPOSITION',
        false,
        'CLARIFICATION',
      );
    }
    if (preflight.kind === 'BLOCKED') {
      return this.result(
        'Não vou gerar os planos enquanto esse contexto de segurança precisar de cuidado ou avaliação profissional.',
        'V2_DECOMPOSITION',
        false,
        'BLOCKED',
      );
    }
    const nutrition = await this.generateDietV2(input);
    const workout = await this.generateWorkoutV2(input);
    return this.result(
      [nutrition.content, workout.content].filter(Boolean).join('\n\n'),
      'V2_DECOMPOSITION',
      nutrition.generationCompleted && workout.generationCompleted,
      workout.workoutDisposition,
    );
  }

  private async adaptDiet(
    input: CoachPlanningExecutionDispatchInput,
  ): Promise<CoachPlanningDispatchResult> {
    if (!this.currentNutritionPlanReader) {
      throw new ServiceUnavailableException(
        'Reader canônico Nutrition indisponível',
      );
    }
    const current = await this.currentNutritionPlanReader.getCurrent(
      input.userId,
    );
    if (!current) {
      return this.result(
        'Você ainda não possui um plano alimentar ativo para adaptar.',
        'NUTRITION_CANONICAL_READER',
        false,
      );
    }
    return this.result(
      'Seu plano atual está disponível, mas essa adaptação ainda precisa de revisão antes de ser aplicada. Nenhuma alteração foi feita.',
      'NUTRITION_CANONICAL_READER',
      false,
      'CLARIFICATION',
    );
  }

  private async generateDietV2(
    input: CoachPlanningExecutionDispatchInput,
  ): Promise<CoachPlanningDispatchResult> {
    if (
      !input.nutritionV2 ||
      !this.nutritionV2Executor ||
      !this.nutritionV2Formatter
    ) {
      throw new ServiceUnavailableException(
        'Rota Nutrition V2 selecionada sem infraestrutura executável',
      );
    }
    const result = await this.nutritionV2Executor.execute({
      generationInput: input.nutritionV2.generationInput,
      ownership: {
        userId: input.userId,
        profileId: input.nutritionV2.profileId,
      },
      correlationId: input.nutritionV2.correlationId,
      traceId: input.nutritionV2.traceId,
      continuationOperationKey: input.nutritionV2.continuationOperationKey,
    });
    return this.result(
      this.nutritionV2Formatter.format(result, {
        userDisplayName: this.displayName(
          input.nutritionV2.generationInput.snapshot?.identity?.displayName,
        ),
      }),
      'DIET_V2',
      result.aiJobCompleted,
    );
  }

  private async generateWorkoutV2(
    input: CoachPlanningExecutionDispatchInput,
  ): Promise<CoachPlanningDispatchResult> {
    if (!canGenerateWorkout(input.decision, input.workoutMutationReady))
      return this.noLegacyGeneration(input.legacyIntent);
    if (
      !input.workoutV2 ||
      !this.workoutV2Executor ||
      !this.workoutV2Formatter
    ) {
      throw new ServiceUnavailableException(
        'Rota Workout V2 selecionada sem infraestrutura executável',
      );
    }
    const result = await this.workoutV2Executor.execute({
      generationInput: input.workoutV2.generationInput,
      ownership: {
        userId: input.userId,
        profileId: input.workoutV2.profileId,
      },
      executionContext: {
        correlationId: input.workoutV2.correlationId,
        sourceMessageId: input.workoutV2.sourceMessageId,
        traceId: input.workoutV2.traceId,
      },
    });
    if (result.kind === 'CLARIFICATION') {
      return this.result(
        this.workoutClarification([
          ...result.missingFields,
          ...result.confirmationRequiredFields,
        ]),
        'WORKOUT_V2',
        false,
        'CLARIFICATION',
      );
    }
    if (result.kind === 'BLOCKED') {
      return this.result(
        'Não vou gerar um treino enquanto esse contexto de segurança precisar de cuidado ou avaliação profissional.',
        'WORKOUT_V2',
        false,
        'BLOCKED',
      );
    }
    const content = this.workoutV2Formatter
      .format(result.document, {
        preferredName: coachUserFirstName(
          input.workoutV2.generationInput.snapshot.identity,
          input.userId,
        ),
        weekdays: result.document.sessions.map(
          (session) =>
            result.projection.days.find(
              (day) => day.dayNumber === session.sequence,
            )?.weekday ?? null,
        ),
      })
      .join('\n\n')
      .trimEnd();
    return this.result(content, 'WORKOUT_V2', true, 'PLAN');
  }

  private async readCurrentWorkout(
    input: CoachPlanningExecutionDispatchInput,
  ): Promise<CoachPlanningDispatchResult> {
    if (!this.currentWorkoutPlanReader) {
      throw new ServiceUnavailableException(
        'Reader canônico Workout V2 indisponível',
      );
    }
    const content = await this.currentWorkoutPlanReader.present(
      input.userId,
      input.currentMessage ?? '',
      input.referenceDate ?? new Date(),
    );
    return this.result(content, 'WORKOUT_V2_READER', false);
  }

  private async readCurrentNutrition(
    input: CoachPlanningExecutionDispatchInput,
  ): Promise<CoachPlanningDispatchResult> {
    if (!this.currentNutritionPlanReader || !this.currentNutritionPresenter) {
      throw new ServiceUnavailableException(
        'Reader canônico Nutrition indisponível',
      );
    }
    const plan = await this.currentNutritionPlanReader.getCurrent(input.userId);
    if (!plan) {
      return this.result(
        'Você ainda não possui um plano alimentar ativo.',
        'NUTRITION_CANONICAL_READER',
        false,
      );
    }
    const content =
      input.decision?.goal === CONVERSATION_GOAL.SHOW_PLAN_STATUS
        ? `Seu plano alimentar ativo é *${plan.title}*.`
        : this.currentNutritionPresenter.present(plan);
    return this.result(content, 'NUTRITION_CANONICAL_READER', false);
  }

  private executeUnsupportedGoal(
    _goal: never,
    userId: string,
    legacyIntent: CoachCommandIntent,
  ): Promise<CoachPlanningDispatchResult> {
    return this.executeLegacyIntent(userId, legacyIntent);
  }

  private executeUnsupportedIntent(
    _intent: never,
  ): CoachPlanningDispatchResult {
    void _intent;
    return this.result(this.unknownIntentMessage(), 'NO_GENERATION', false);
  }

  private result(
    content: string,
    executor: CoachPlanningExecutor,
    generationCompleted: boolean,
    workoutDisposition?: CoachPlanningDispatchResult['workoutDisposition'],
  ): CoachPlanningDispatchResult {
    return Object.freeze({
      content,
      executor,
      generationCompleted,
      fallbackApplied: false,
      workoutDisposition,
    });
  }

  private workoutClarification(fields: readonly string[]): string {
    const field = fields[0];
    const messages: Readonly<Record<string, string>> = Object.freeze({
      MODALITY:
        'Você pretende treinar em academia, em casa, ao ar livre ou em outra modalidade?',
      EXPERIENCE:
        'Como você descreve sua experiência nessa modalidade: iniciante, intermediária ou avançada?',
      WEEKLY_FREQUENCY:
        'Em quantos dias da semana você realmente consegue treinar?',
      SESSION_DURATION:
        'Quanto tempo você normalmente tem disponível para cada treino?',
      ENVIRONMENT: 'Em qual ambiente seus treinos vão acontecer?',
      EQUIPMENT: 'Quais equipamentos você terá disponíveis para treinar?',
      PHYSICAL_LIMITATIONS:
        'Você tem alguma limitação física que eu precise considerar?',
      PERCEIVED_CONDITIONING:
        'Como você percebe seu condicionamento hoje: baixo, moderado ou alto?',
      TARGET_DISTANCE: 'Qual distância você quer completar?',
      CURRENT_RUNNING_DISTANCE:
        'Hoje você consegue correr quantos km sem parar? Responda com a unidade (ex.: 2 km ou 500 m), ou 0 se ainda não corre.',
    });
    return (
      (field ? messages[field] : undefined) ??
      'Preciso confirmar alguns dados do seu contexto antes de montar um treino seguro.'
    );
  }

  private unknownIntentMessage(): string {
    return 'Posso te ajudar com alimentação, treino ou acompanhar sua evolução. Me conta com suas palavras o que você precisa agora.';
  }

  private goalLabel(goal: string): string {
    const labels: Record<string, string> = {
      WEIGHT_LOSS: 'emagrecimento',
      MUSCLE_GAIN: 'ganho de massa muscular',
      MAINTENANCE: 'manutenção e evolução física',
    };

    return labels[goal] ?? 'evolução física';
  }

  private formatNumber(value: number): string {
    return Number(value.toFixed(2)).toString().replace('.', ',');
  }

  private displayName(
    value:
      | GenerateNutritionPlanV2Input['snapshot']['identity']['displayName']
      | undefined,
  ): string | undefined {
    return value?.status === 'KNOWN' ? value.value : undefined;
  }
}
