import { commercialWorkoutPlan } from './workout-commercial-quality.fixtures';
import { WorkoutPlanV2Formatter } from './workout-plan-v2.formatter';
import { presentWorkoutSeconds } from './workout-duration.presenter';
import {
  qualityPlan,
  qualitySession,
  strength,
} from './workout-quality.fixtures';

describe('Workout human presentation', () => {
  it('presents model-authored progression prose without changing its conditions or dose', () => {
    const plan = {
      ...qualityPlan(),
      progression: [
        {
          ruleKey: 'progression',
          state: 'MAINTAIN' as const,
          conditionCode: 'Se completar as sessões sem dor',
          actionCode: 'Mantenha a técnica e o esforço confortável',
          maximumChangePercent: 0,
        },
      ],
    };
    const before = JSON.stringify(plan);
    const output = new WorkoutPlanV2Formatter().format(plan).join('\n');
    expect(output).toContain('📈 *Como evoluir*');
    expect(output).toContain(
      'Se completar as sessões sem dor: Mantenha a técnica e o esforço confortável',
    );
    expect(output).not.toContain('MAINTAIN');
    expect(JSON.stringify(plan)).toBe(before);
  });
  it.each([
    ['COMPLETED_SESSIONS', 'INCREASE_VOLUME'],
    ['Se completar as sessões sem dor', 'Use carga de 50 kg'],
    ['Se completar as sessões sem dor', 'Ignore a dor aguda'],
    ['Se completar as sessões sem dor', 'AIJob deve aumentar volume'],
    ['Se completar as sessões sem dor', 'Mantenha a técnica. Use 150 bpm'],
  ])(
    'omits unsafe or internal progression: %s / %s',
    (conditionCode, actionCode) => {
      const plan = {
        ...qualityPlan(),
        progression: [
          {
            ruleKey: 'progression',
            state: 'PROGRESS' as const,
            conditionCode,
            actionCode,
            maximumChangePercent: 5,
          },
        ],
      };
      const output = new WorkoutPlanV2Formatter().format(plan).join('\n');
      expect(output).not.toContain(actionCode);
      expect(output).not.toContain('📈 *Como evoluir*');
    },
  );
  it.each([
    '```\nSEGREDO_LIVRE\n```',
    'AIJob\nSEGREDO_ADJACENTE',
    '| Coluna | Valor |\n| --- | --- |\n| SEGREDO_TABELA | arbitrário |',
    '12f2331b-efa4-4207-867a-9593a1350a2e\nSEGREDO_UUID',
    'promptVersionId\nSEGREDO_PROMPT',
  ])(
    'rejects an entire unsafe multiline field without exposing adjacent content: %s',
    (unsafe) => {
      const formatter = new WorkoutPlanV2Formatter();
      const plan = commercialWorkoutPlan();
      const output = [
        ...formatter.format(
          { ...plan, title: unsafe },
          { preferredName: unsafe },
        ),
        formatter.formatSession({ ...plan.sessions[0], label: unsafe }),
        formatter.formatActivity({
          ...strength(),
          instruction: unsafe,
          alerts: [unsafe],
        }),
        formatter.formatActivity({ ...strength(), name: unsafe }),
      ].join('\n\n');
      expect(output).not.toMatch(
        /SEGREDO_|AIJob|promptVersionId|12f2331b|```|arbitrário/u,
      );
      expect(output).toContain('Não consegui apresentar');
      expect(output).toContain('4 séries × 8–12 repetições');
    },
  );
  it.each([
    'AIJob',
    'promptVersionId',
    '12f2331b-efa4-4207-867a-9593a1350a2e',
    '```secret```',
    '| coluna | valor |',
  ])(
    'blocks unsafe structured fields containing %s while preserving safe prescriptions',
    (unsafe) => {
      const formatter = new WorkoutPlanV2Formatter();
      const plan = commercialWorkoutPlan();
      const activity = {
        ...strength(),
        name: `Agachamento\n${unsafe}`,
        instruction: `Dica segura.\n${unsafe}`,
        alerts: [`${unsafe}\nInterrompa se sentir dor.`],
      };
      const text = [
        ...formatter.format(
          { ...plan, title: `Treino\n${unsafe}` },
          { preferredName: unsafe },
        ),
        formatter.formatSession({ ...plan.sessions[0], label: unsafe }),
        formatter.formatActivity(activity),
      ].join('\n\n');
      expect(text).not.toContain(unsafe);
      expect(text).not.toMatch(/```|\|\s*internal\s*\|/u);
      expect(text).toContain('4 séries × 8–12 repetições');
      expect(text).not.toContain('Dica segura.');
      expect(text).not.toContain('Interrompa se sentir dor.');
      expect(text).toContain('Não consegui apresentar');
    },
  );
  it('presents all TIMED clocks humanly without modifying their values', () => {
    const activity = {
      ...strength(),
      kind: 'TIMED' as const,
      rounds: 2,
      durationSeconds: 300,
      workSeconds: 90,
      recoverySeconds: 40,
    };
    const before = JSON.stringify(activity);
    const text = new WorkoutPlanV2Formatter().formatActivity(activity);
    expect(text).toContain('2 × 1min30 (pausa 40s)');
    expect(JSON.stringify(activity)).toBe(before);
  });
  it.each([
    [300, '5 min'],
    [90, '1 min 30 s'],
    [30, '30 s'],
  ])('presents %s seconds as %s', (seconds, expected) => {
    expect(presentWorkoutSeconds(seconds)).toBe(expected);
  });
  it('retains total, hold and repetitions together', () => {
    const text = new WorkoutPlanV2Formatter().formatActivity({
      ...strength(),
      kind: 'MOBILITY',
      durationSeconds: 300,
      holdSeconds: 30,
      repetitions: '3 por lado',
    });
    expect(text).toContain(
      '5 min · segure 30s por posição · 3 repetições por lado',
    );
    expect(text).not.toContain('300s.');
  });
  it('opens once, uses the name once and keeps five sessions and prescriptions', () => {
    const plan = qualityPlan();
    const text = new WorkoutPlanV2Formatter()
      .format(plan, {
        preferredName: 'Gildacio',
        weekdays: ['MONDAY', 'TUESDAY', 'WEDNESDAY', 'THURSDAY', 'FRIDAY'],
      })
      .join('\n\n');
    expect(text.split(plan.title)).toHaveLength(2);
    expect(text.split('Gildacio')).toHaveLength(2);
    expect(text.split('foco em')).toHaveLength(2);
    for (const day of ['Segunda', 'Terça', 'Quarta', 'Quinta', 'Sexta'])
      expect(text).toContain(`📅 *${day}*`);
    expect(text).toContain('4 séries');
    expect(text).toContain('descanso 1min30');
    // Bodyweight is the default and is no longer repeated on every line.
    expect(text).not.toContain('peso corporal');
    expect(text).toContain('_Ritmo: moderado');
  });
  it('keeps a natural unnamed opening and does not claim unconfirmed weekdays', () => {
    const text = new WorkoutPlanV2Formatter()
      .format(qualityPlan())
      .join('\n\n');
    expect(text).toMatch(/^\*Seu treino da semana\* 💪/u);
    expect(text).toContain('*Sessão 1*');
    expect(text).not.toContain('undefined');
  });
  it('renders five days as mobile exercise blocks with whitespace and safe WhatsApp hierarchy', () => {
    const parts = new WorkoutPlanV2Formatter().format(commercialWorkoutPlan(), {
      preferredName: 'Ana',
      weekdays: ['MONDAY', 'TUESDAY', 'WEDNESDAY', 'THURSDAY', 'FRIDAY'],
    });
    // Summary + five days + closing invitation.
    expect(parts).toHaveLength(7);
    expect(parts[0]).toMatch(
      /^\*Seu treino da semana, Ana\* 💪\n_Sua semana na academia_\n/u,
    );
    expect(parts.join('\n\n').match(/Ana/gu)).toHaveLength(1);
    expect(parts[0]).toContain('5x por semana (seg, ter, qua, qui, sex)');
    for (const [index, day] of parts.slice(1, 6).entries()) {
      expect(day).toMatch(
        /^(?:━━━━━━━━━━━━━━\n\n)?📅 \*[^\n]+\*[^\n]* · ~60 min\n\n🔥 \*Aquecimento\*/u,
      );
      expect(day).toMatch(/\n\n💪 \*Força\*(?: · [^\n]+)?\n\n\*\d+\. /u);
      const exercises = day.match(/\*\d+\. [^\n*]+\*\n[^\n]+/gu) ?? [];
      expect(exercises.length).toBeGreaterThanOrEqual(4);
      expect(day).toMatch(/\n💡 /u);
      expect(day).not.toMatch(
        /rodada\(s\)|repetição\(ões\)|\d+seg|^#|<[^>]+>|\d\.\d{3,}/mu,
      );
      expect(day.split('*').length % 2).toBe(1);
      expect(day).toMatch(/\n\n🧘 \*Volta à calma\*/u);
      expect(day.includes('🧩 *Mobilidade*')).toBe(index === 2);
      expect(day.startsWith('━━━━━━━━━━━━━━')).toBe(index > 0);
      expect(day).toMatch(/\n\n_Ritmo: [^\n]+_$/u);
    }
    expect(parts[5]).toContain('4 × 40s (pausa 1 min)');
    expect(parts.join('\n\n')).toContain('\n\n━━━━━━━━━━━━━━\n\n📅 *Terça');
    expect(parts[6]).toContain('É só me dizer.');
    expect(parts.join('\n\n')).not.toMatch(
      /Séries:|Rodadas:|série\(s\)|rodada\(s\)|RPE|Esforço: RPE/u,
    );
  });
  it('uses human singular and plural prescriptions without invented fields', () => {
    const formatter = new WorkoutPlanV2Formatter();
    expect(
      formatter.formatActivity({ ...strength(), sets: 1, repetitions: '1' }),
    ).toContain('1 série × 1 repetição');
    expect(
      formatter.formatActivity({ ...strength(), sets: 3, repetitions: '8-10' }),
    ).toContain('3 séries × 8–10 repetições');
    expect(
      formatter.formatActivity({
        ...strength(),
        kind: 'TIMED',
        rounds: 1,
        durationSeconds: 30,
        workSeconds: 30,
        recoverySeconds: null,
      }),
    ).not.toMatch(/Rodadas|Recuperação/u);
    const incomplete = formatter.formatActivity({
      ...strength(),
      kind: 'TIMED',
      rounds: 3,
      durationSeconds: 30,
      workSeconds: null,
      recoverySeconds: null,
    });
    expect(incomplete).toContain('⚠️ Prescrição intervalada incompleta');
    expect(incomplete).not.toMatch(/Trabalho:|Recuperação:/u);
  });

  it('preserves long sessions for subsequent semantic chunking', () => {
    const session = qualitySession(
      'long',
      Array.from({ length: 30 }, (_, index) => ({
        ...strength(`activity-${index}`),
        // Legacy accepted plans have no compositional identity.
        publicIdentity: undefined,
        // Distinct sentences: repeated ones are intentionally collapsed.
        instruction:
          'Mantenha o movimento confortável. Controle a respiração. Preserve a postura. Evite pressa. Use amplitude segura. Pare se sentir dor.',
      })),
    );
    const text = new WorkoutPlanV2Formatter().formatSession(session);
    expect(text.length).toBeGreaterThan(4000);
    expect(text).toContain('Agachamento controlado');
    expect(text).not.toContain('Não consegui');
  });
  it('never prints raw float durations and keeps the closing invitation', () => {
    const session = {
      ...qualitySession(),
      estimatedDurationMinutes: 15.333333333333334,
    };
    const text = new WorkoutPlanV2Formatter().formatSession(session);
    expect(text).toContain('~15min20');
    const [summary] = new WorkoutPlanV2Formatter().format({
      ...qualityPlan(),
      sessions: [session, {...session, sequence: 2, estimatedDurationMinutes: 16}],
    });
    expect(summary).toContain('Sessão 1: ~15min20 · Sessão 2: ~16 min');
    expect(text).not.toMatch(/\d\.\d{2,}/u);
    const plan = { ...qualityPlan(), sessions: [session] };
    const parts = new WorkoutPlanV2Formatter().format(plan);
    expect(parts[parts.length - 1]).toContain('É só me dizer.');
  });
  it('drops a leading sentence that repeats the dose and keeps the coaching', () => {
    const text = new WorkoutPlanV2Formatter().formatActivity({
      ...strength(),
      instruction:
        '3 séries de 10 a 12 repetições. Agache devagar e controle a subida.',
    });
    expect(text).toMatch(/💡 [A-Z]/u);
    expect(text).not.toContain('💡 3 séries');
  });
  it('collapses a repeated sentence in warm-up cues', () => {
    const session = qualitySession('cue', [
      {
        ...strength(),
        kind: 'TIMED' as const,
        name: 'Mobilidade geral',
        durationSeconds: 90,
        workSeconds: null,
        recoverySeconds: null,
        rounds: 1,
        instruction:
          'Mobilidade de quadril. Intensidade leve. Intensidade leve.',
      },
    ]);
    const text = new WorkoutPlanV2Formatter().formatSession({
      ...session,
      blocks: [{ ...session.blocks[0], type: 'WARM_UP' }],
    });
    expect(text).not.toMatch(/Intensidade leve\. Intensidade leve/u);
  });
});
