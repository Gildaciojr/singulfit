import { WorkoutPlanV2Validator } from './workout-plan-v2.validator';
import { WorkoutPlanningStrategyService } from './workout-planning-strategy.service';
import { workoutGymPrimaryWorkIssues } from './workout-plan-v2-quality.policy';
import { WorkoutPlanV2Formatter } from './workout-plan-v2.formatter';
import { GenerateWorkoutPlanV2InputBuilder } from './generate-workout-plan-v2-input.builder';
import { WorkoutPlanningReadinessService } from './workout-planning-readiness.service';
import { commercialWorkoutPlan } from './workout-commercial-quality.fixtures';
import {
  qualityCandidate,
  qualityContext,
  qualitySession,
} from './workout-quality.fixtures';
import { routingSnapshot } from '../../conversation/tests/conversation-routing.fixtures';
import type {
  MobilityActivity,
  StrengthActivity,
  WorkoutSessionV2,
  WorkoutActivityV2,
} from './workout-plan-v2.contract';

// Synthetic programming examples for contract tests, never a production exercise catalog.
function lift(name: string, key: string): StrengthActivity {
  const source = commercialWorkoutPlan()
    .sessions.flatMap((session) =>
      session.blocks.flatMap((block) => block.activities),
    )
    .find((activity) => activity.name === name);
  if (!source || source.kind !== 'STRENGTH')
    throw new Error(`Missing fixture lift ${name}`);
  const dose = source.repetitions.match(/^(\d+)[–-](\d+)$/u);
  if (!dose) throw new Error('Fixture must have an explicit repetition range');
  return {
    ...source,
    activityKey: key,
    prescription: {
      execution: {
        kind: 'COUNT',
        minimum: Number(dose[1]),
        maximum: Number(dose[2]),
        perSide: false,
        alternating: false,
      },
      effort: { kind: 'RIR', value: 3 },
      load: null,
      enduranceMetrics: [],
    },
  };
}
function mobility(key: string, seconds = 180): MobilityActivity {
  return {
    activityKey: key,
    name: 'Mobilidade de quadril',
    kind: 'MOBILITY',
    source: 'MODEL_GENERATED',
    movementPattern: 'MOBILITY',
    equipment: ['BODYWEIGHT'],
    durationSeconds: seconds,
    holdSeconds: null,
    repetitions: null,
    publicIdentity: {
      plane: 'SAGITTAL',
      targetRegion: 'HIPS',
      bodyPosition: 'STANDING',
      jointAction: 'FLEXION',
    },
    instruction: 'Mova o quadril de forma confortável, sem forçar a amplitude.',
    alerts: [],
    appliedConstraintCodes: [],
  };
}
function session(
  key: string,
  label: string,
  activities: readonly WorkoutActivityV2[],
  preparationSeconds = 180,
  totalMinutes = preparationSeconds >= 1800 ? 60 : 30,
): WorkoutSessionV2 {
  const base = qualitySession(key, activities);
  return {
    ...base,
    label,
    estimatedDurationMinutes: totalMinutes,
    blocks: [
      {
        blockKey: `${key}-prep`,
        type: 'MOBILITY',
        title: 'Preparação',
        estimatedDurationMinutes: preparationSeconds / 60,
        activities: [mobility(`${key}-prep-mobility`, preparationSeconds)],
      },
      {
        ...base.blocks[0],
        estimatedDurationMinutes: totalMinutes - preparationSeconds / 60,
      },
    ],
  };
}
function validate(
  sessions: readonly WorkoutSessionV2[],
  experience: 'BEGINNER' | 'INTERMEDIATE' = 'INTERMEDIATE',
  objective: 'HYPERTROPHY' | 'STRENGTH' = 'HYPERTROPHY',
) {
  const context = qualityContext(
    ['MONDAY', 'WEDNESDAY', 'FRIDAY'].slice(0, sessions.length),
  );
  const gymContext = {
    ...context,
    training: {
      ...context.training,
      objective: {
        status: 'CONFIRMED' as const,
        value: objective,
      },
      experience: { status: 'CONFIRMED' as const, value: experience },
      sessionDurationMinutes: {
        status: 'CONFIRMED' as const,
        value: sessions[0].estimatedDurationMinutes,
      },
    },
  };
  const strategy = {
    ...new WorkoutPlanningStrategyService().build(gymContext),
    authorizedEquipment: commercialWorkoutPlan().strategy.authorizedEquipment,
  };
  return new WorkoutPlanV2Validator().validate(
    { ...qualityCandidate([...sessions]), objective },
    gymContext,
    strategy,
    false,
    false,
    false,
    true,
  );
}

describe('P0.1 contextual commercial quality', () => {
  it.each(['MOBILITY_SESSION', 'ACTIVE_RECOVERY_SESSION'] as const)(
    'does not force resistance work into explicit %s with a historical gym profile',
    (artifactType) => {
      const candidate = {
        ...qualityCandidate([
          session('recovery', 'Recuperação ativa', [
            mobility('recovery-mobility', 600),
          ]),
        ]),
        artifactType,
      };
      expect(
        workoutGymPrimaryWorkIssues(candidate, qualityContext(['MONDAY'])),
      ).toEqual([]);
    },
  );
  it.each(['HYPERTROPHY', 'STRENGTH'] as const)(
    'supports contextual %s programming without selecting a fixed split',
    (objective) => {
      expect(
        validate(
          [
            session('main', 'Superiores', [
              lift('Supino reto com barra', 'bench'),
              lift('Remada baixa na polia', 'row'),
            ]),
          ],
          'INTERMEDIATE',
          objective,
        ).issues.filter((issue) => issue.severity === 'ERROR'),
      ).toEqual([]);
    },
  );
  it('does not retroactively apply new generation quality checks to historical/stored validation', () => {
    const context = qualityContext(['MONDAY']);
    const candidate = qualityCandidate([
      session('old', 'Mobilidade', [mobility('old-mobility', 600)]),
    ]);
    const result = new WorkoutPlanV2Validator().validate(
      candidate,
      context,
      new WorkoutPlanningStrategyService().build(context),
    );
    expect(
      result.issues.some((issue) => issue.code === 'GYM_PRIMARY_WORK_MISSING'),
    ).toBe(false);
  });
  it('rejects mobility replacing every primary lift in a conventional gym session', () => {
    const result = validate([
      session('chest', 'Peito e tríceps', [mobility('not-a-lift', 600)]),
    ]);
    expect(result.issues).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          code: 'GYM_PRIMARY_WORK_MISSING',
          severity: 'ERROR',
          path: 'chest',
        }),
      ]),
    );
  });
  it('rejects explicit preparation clocks that exceed even the maximum executable main work', () => {
    const result = validate([
      session(
        'chest',
        'Peito e tríceps',
        [lift('Supino reto com barra', 'bench')],
        2400,
      ),
    ]);
    expect(result.issues).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          code: 'GYM_PREPARATION_DOMINATES',
          severity: 'ERROR',
          path: 'chest',
        }),
      ]),
    );
  });
  it('accepts complementary chest/triceps, back/biceps and legs without prescribing a universal split', () => {
    const sessions = [
      session('push', 'Peito e tríceps', [
        lift('Supino reto com barra', 'bench'),
        lift('Supino inclinado com halteres', 'incline'),
        lift('Extensão de tríceps na polia', 'triceps'),
      ]),
      session('pull', 'Costas e bíceps', [
        lift('Remada baixa na polia', 'row'),
        lift('Puxada frontal na polia', 'pulldown'),
        lift('Rosca alternada com halteres', 'curl'),
      ]),
      session('legs', 'Pernas', [
        lift('Agachamento com barra', 'squat'),
        lift('Levantamento romeno com halteres', 'hinge'),
        lift('Leg press', 'press'),
        lift('Flexão de joelhos na máquina', 'leg-curl'),
        lift('Elevação de panturrilhas em pé', 'calves'),
      ]),
    ];
    expect(validate(sessions)).toEqual({ status: 'VALID', issues: [] });
    const plan = { ...commercialWorkoutPlan(), sessions };
    const output = new WorkoutPlanV2Formatter().format(plan).join('\n');
    expect(output).toContain('Peito e tríceps');
    expect(output).toContain('Costas e bíceps');
    expect(output).toContain('Pernas');
    expect(output).toMatch(/Supino/iu);
  });
  it('accepts an appropriate beginner full-body composition and arbitrary valid exercise names', () => {
    const full = [
      lift('Agachamento com barra', 'a'),
      lift('Supino reto com barra', 'b'),
      lift('Remada baixa na polia', 'c'),
    ].map((activity) => ({
      ...activity,
      sets: 2,
      intensity: 'LIGHT' as const,
      name: `Variação técnica ${activity.activityKey}`,
    }));
    expect(
      validate(
        [session('full', 'Corpo inteiro iniciante', full, 180, 20)],
        'BEGINNER',
      ),
    ).toEqual({ status: 'VALID', issues: [] });
  });
  it.each([
    ['quero treinar em casa', ['BODYWEIGHT']],
    [
      'quero treinar em casa, tenho halteres disponíveis',
      ['BODYWEIGHT', 'DUMBBELL'],
    ],
    [
      'quero treinar em casa, tenho elásticos disponíveis',
      ['BODYWEIGHT', 'RESISTANCE_BAND'],
    ],
  ] as const)(
    'uses the safe home baseline and voluntary equipment: %s',
    (message, equipment) => {
      const declared = new GenerateWorkoutPlanV2InputBuilder(
        {} as never,
        {} as never,
      ).recognizeDeclaredContext(message);
      if (
        !declared.environment ||
        declared.environment.status === 'NOT_SET' ||
        !declared.equipment ||
        declared.equipment.status === 'NOT_SET'
      )
        throw new Error('Home fixture facts missing');
      expect(declared.environment?.value).toBe('HOME');
      expect(declared.equipment?.value).toEqual(
        expect.arrayContaining([...equipment]),
      );
      expect(declared.equipment?.value).toHaveLength(equipment.length);
      const readiness = new WorkoutPlanningReadinessService().evaluate(
        routingSnapshot(),
        'WEEKLY_PLAN',
        'HOME_WORKOUT',
        declared,
        false,
      );
      expect(readiness.missingFields).not.toContain('EQUIPMENT');
      expect(readiness.confirmationRequiredFields).not.toContain('EQUIPMENT');
    },
  );
});
