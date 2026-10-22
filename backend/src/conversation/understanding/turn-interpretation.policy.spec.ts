import { CoachProfileAcquisitionField } from '@prisma/client';
import {
  TURN_INTERPRETATION_VERSION,
  type InterpretedEffect,
  type InterpretedFact,
  type TurnInterpretation,
} from '../contracts/turn-interpretation.contract';
import {
  authorizeInterpretedWorkoutEffect,
  interpretedFactDisposition,
} from './turn-interpretation.policy';

const message = (content: string) => ({ id: 'message-id', content });
function turn(
  effect: Partial<InterpretedEffect> & { readonly quote: string },
): TurnInterpretation {
  return {
    version: TURN_INTERPRETATION_VERSION,
    messageId: 'message-id',
    source: 'MODEL',
    effect: {
      kind: effect.kind ?? 'GENERATE_WORKOUT',
      modality: effect.modality ?? 'UNSPECIFIED',
      polarity: effect.polarity ?? 'AFFIRMED',
      subject: effect.subject ?? 'SELF',
      evidence: { messageId: 'message-id', quote: effect.quote },
    },
    facts: [],
    pendingQuestion: null,
    ambiguity: null,
  };
}

describe('authorizeInterpretedWorkoutEffect (B1/D3)', () => {
  it.each([
    'pode preparar minha ficha?',
    'me arruma um treino pra essa semana',
    'bora montar meu treino de hoje',
  ])('authorizes "%s" without a closed vocabulary', (content) => {
    expect(
      authorizeInterpretedWorkoutEffect(turn({ quote: content }), message(content)),
    ).toEqual({ authorized: true, effect: 'GENERATE' });
  });

  it('keeps UPDATE as UPDATE', () => {
    const content = 'troca o treino de quarta por um de pernas';
    expect(
      authorizeInterpretedWorkoutEffect(
        turn({ quote: content, kind: 'UPDATE_WORKOUT' }),
        message(content),
      ),
    ).toEqual({ authorized: true, effect: 'UPDATE' });
  });

  it.each([
    [
      'monta um treino para minha esposa',
      { subject: 'THIRD_PARTY' as const },
      'NOT_SELF',
    ],
    ['se eu quisesse um treino, como seria?', { subject: 'HYPOTHETICAL' as const }, 'NOT_SELF'],
    ['não quero treino agora', { polarity: 'NEGATED' as const }, 'NOT_AFFIRMED'],
    ['acho que talvez um treino', { polarity: 'UNCERTAIN' as const }, 'NOT_AFFIRMED'],
  ])('never authorizes "%s"', (content, override, reason) => {
    expect(
      authorizeInterpretedWorkoutEffect(
        turn({ quote: content, ...override }),
        message(content),
      ),
    ).toEqual({ authorized: false, reason });
  });

  it('the deterministic refusal veto wins over a model that misread the turn', () => {
    const content = 'gere um treino. Não, pensando bem, não gere treino nenhum';
    expect(
      authorizeInterpretedWorkoutEffect(
        turn({ quote: 'gere um treino' }),
        message(content),
      ),
    ).toEqual({ authorized: false, reason: 'REFUSED_IN_MESSAGE' });
  });

  it('refuses a quote that is not literally in the message', () => {
    expect(
      authorizeInterpretedWorkoutEffect(
        turn({ quote: 'gere um treino' }),
        message('como foi seu dia?'),
      ),
    ).toEqual({ authorized: false, reason: 'QUOTE_NOT_IN_MESSAGE' });
  });

  it('refuses an interpretation of another message', () => {
    expect(
      authorizeInterpretedWorkoutEffect(
        { ...turn({ quote: 'gere um treino' }), messageId: 'other' },
        message('gere um treino'),
      ),
    ).toEqual({ authorized: false, reason: 'WRONG_MESSAGE' });
  });

  it('a read request is never a generation', () => {
    const content = 'manda o treino de novo';
    expect(
      authorizeInterpretedWorkoutEffect(
        turn({ quote: content, kind: 'READ_WORKOUT' }),
        message(content),
      ),
    ).toEqual({ authorized: false, reason: 'NO_WORKOUT_EFFECT' });
  });
});

describe('interpretedFactDisposition (B1)', () => {
  const fact = (
    content: string,
    override: Partial<InterpretedFact>,
  ): InterpretedFact => ({
    field: CoachProfileAcquisitionField.AVAILABLE_EQUIPMENT,
    value: ['ELASTIC_BAND'],
    polarity: 'AFFIRMED',
    subject: 'SELF',
    kind: 'STATED',
    evidence: { messageId: 'message-id', quote: content },
    ...override,
  });

  it('writes an ordinary stated fact ("só tenho elástico")', () => {
    const content = 'só tenho elástico';
    expect(interpretedFactDisposition(fact(content, {}), message(content))).toBe(
      'WRITE',
    );
  });

  it('a clear self negative advances ("não tenho alergia")', () => {
    const content = 'não tenho alergia';
    expect(
      interpretedFactDisposition(
        fact(content, {
          field: CoachProfileAcquisitionField.ALLERGIES,
          value: [],
          polarity: 'NEGATED',
        }),
        message(content),
      ),
    ).toBe('WRITE');
  });

  it('a named health item keeps the confirmation step', () => {
    const content = 'tenho alergia a amendoim';
    expect(
      interpretedFactDisposition(
        fact(content, {
          field: CoachProfileAcquisitionField.ALLERGIES,
          value: ['amendoim'],
        }),
        message(content),
      ),
    ).toBe('ASK_CONFIRMATION');
  });

  it('uncertain becomes a question, never a fact', () => {
    const content = 'acho que uns 45 minutos';
    expect(
      interpretedFactDisposition(
        fact(content, {
          field: CoachProfileAcquisitionField.SESSION_DURATION_MINUTES,
          value: 45,
          polarity: 'UNCERTAIN',
        }),
        message(content),
      ),
    ).toBe('ASK_CONFIRMATION');
  });

  it.each([
    ['minha irmã tem alergia a camarão', { subject: 'THIRD_PARTY' as const }],
    ['ela disse "tenho dor no joelho"', { subject: 'QUOTED' as const }],
  ])('ignores "%s" for the customer profile', (content, override) => {
    expect(
      interpretedFactDisposition(
        fact(content, {
          field: CoachProfileAcquisitionField.PHYSICAL_LIMITATIONS,
          ...override,
        }),
        message(content),
      ),
    ).toBe('IGNORE');
  });

  it('ignores a fact whose evidence is not in the message', () => {
    expect(
      interpretedFactDisposition(
        fact('tenho halteres', {}),
        message('só tenho elástico'),
      ),
    ).toBe('IGNORE');
  });
});
