import { productiveWorkoutProfileFacts } from './productive-profile-facts';
import {
  interpretRequestFacts,
  requestFactClauses,
  requestIsForThirdParty,
} from './request-fact-interpretation';

// B3 (23/10): facts embedded in a workout request keep subject, polarity and
// correction; the shared parser is reused, never replaced.
describe('facts embedded in the workout request (B3)', () => {
  it.each([
    ['gere um treino, minha esposa treina 3 vezes na semana mas eu consigo 5', {}],
    ['gere um treino de 5 dias pro meu filho', {}],
    ['meu marido treina em casa; eu treino na academia 4x', { environment: 'FULL_GYM', weeklyFrequency: 4 }],
    ['quero um treino em casa, não na academia', { environment: 'HOME' }],
    ['monta um treino pra mim, sem academia, só em casa', { environment: 'HOME' }],
    ['monta meu treino. não treino em casa, vou na academia', { environment: 'FULL_GYM' }],
    ['treino 3 vezes, não, na verdade 4 vezes por semana', { weeklyFrequency: 4 }],
    ['3x por semana, ou melhor, 5x', { weeklyFrequency: 5 }],
    ['não quero treinar 6 vezes, só 3', {}],
    ['preciso d um treino 3x na semana', { weeklyFrequency: 3 }],
  ] as const)('"%s" -> %j', (message, expected) => {
    const facts = productiveWorkoutProfileFacts(message);
    expect({
      ...(facts.environment ? { environment: facts.environment.value } : {}),
      ...(facts.weeklyFrequency
        ? { weeklyFrequency: facts.weeklyFrequency.value }
        : {}),
    }).toEqual(expected);
  });

  it('never keeps a value that the customer denied', () => {
    expect(
      interpretRequestFacts('treino em casa 3 vezes. não, 3 vezes não, sem casa')
        .facts.weeklyFrequency,
    ).toBeNull();
  });

  it('a request without subject, negation or correction is parsed exactly as before', () => {
    const message = 'monta um treino de academia, só tenho halteres, 4x na semana';
    const read = interpretRequestFacts(message);
    expect(read.clauseAware).toBe(false);
  });

  it('keeps literal evidence for every clause', () => {
    const message = 'minha esposa treina em casa, eu vou na academia';
    for (const clause of requestFactClauses(message))
      expect(message).toContain(clause.quote);
    expect(requestFactClauses(message).map((clause) => clause.subject)).toEqual([
      'THIRD_PARTY',
      'SELF',
    ]);
  });

  it.each([
    ['gere um treino de 5 dias pro meu filho', true],
    ['monta uma ficha pra minha esposa', true],
    ['monta meu treino, minha esposa vai junto', false],
    ['gere um treino pra mim', false],
  ])('"%s" is for a third party: %s', (message, expected) => {
    expect(requestIsForThirdParty(message)).toBe(expected);
  });
});
