import {
  declaredWorkoutProfileFacts,
  type DeclaredWorkoutProfileFacts,
} from '../../workout/v2/workout-declared-profile-facts';
import type {
  InterpretationPolarity,
  InterpretationSubject,
} from '../../conversation/contracts/turn-interpretation.contract';

/**
 * B3 (23/10): facts embedded in a workout request, read clause by clause with
 * literal evidence, subject and polarity. The existing shared parser stays the
 * only recognizer; this layer only decides WHICH spans it may read:
 * - a clause about someone else ("minha esposa treina 3x") is never the
 *   customer's fact;
 * - a negated clause ("não na academia", "sem academia") denies, never adds;
 * - a correction ("não, na verdade 4") replaces what it corrects;
 * - two different affirmed values without a correction stay unknown (ask).
 * A request without these markers is parsed exactly as before.
 */
export interface RequestFactClause {
  readonly quote: string;
  readonly subject: InterpretationSubject;
  readonly polarity: InterpretationPolarity;
  readonly correction: boolean;
}

export interface InterpretedRequestFacts {
  readonly facts: DeclaredWorkoutProfileFacts;
  readonly clauses: readonly RequestFactClause[];
  /** True when clause reading changed the plain parse (diagnostics/tests). */
  readonly clauseAware: boolean;
}

const fold = (value: string) =>
  value
    .normalize('NFD')
    .replace(/\p{Diacritic}/gu, '')
    .toLowerCase();

const THIRD_PARTY =
  /\b(?:(?:minha|meu|minhas|meus|sua|seu)\s+(?:esposa|esposo|mulher|marido|namorad[oa]|noiv[oa]|filh[oa]s?|irmaos?|irmas?|mae|pai|amig[oa]s?|cliente|clientes|alun[oa]s?|vizinh[oa]|colega|prim[oa]|ti[oa]|avo|sogr[oa]))\b|^\s*(?:ele|ela|eles|elas)\b|\b(?:para|pra)\s+(?:ele|ela|eles|elas)\b/u;
const SELF = /\b(?:eu|mim|comigo|meu treino|minha ficha|minha rotina)\b/u;
const NEGATION = /\b(?:nao|nem|sem|nunca)\b/u;
const CORRECTION_MARKER =
  /^\s*(?:na verdade|alias|ou melhor|quer dizer|corrigindo)\b\s*/u;

interface ReadClause extends RequestFactClause {
  readonly text: string;
  readonly parsed: DeclaredWorkoutProfileFacts;
  readonly deniedEnvironment?: string;
  readonly deniedFrequency?: number;
}

function readClauses(message: string): readonly ReadClause[] {
  const clauses: ReadClause[] = [];
  let correctNext = false;
  for (const raw of message.split(
    /[.;!?]|,|\b(?:mas|porém|porem)\b|(?=\b(?:na verdade|aliás|alias|ou melhor|quer dizer)\b)/iu,
  )) {
    const quote = raw.trim();
    if (!quote) continue;
    const text = fold(quote);
    const body = text.replace(CORRECTION_MARKER, '').trim();
    // A bare "não" or "ou melhor" between two values marks the next one as the correction.
    if (!body || /^(?:nao|nem)$/u.test(body)) {
      correctNext = true;
      continue;
    }
    const parsed = declaredWorkoutProfileFacts(body);
    let deniedEnvironment: string | undefined;
    let deniedFrequency: number | undefined;
    if (NEGATION.test(body)) {
      // A negation denies a field only when it is what removes the value
      // ("não na academia") or when it follows the value ("3 vezes não").
      // "academia sem máquinas" keeps the gym: the parser still reads it.
      const stripped = declaredWorkoutProfileFacts(
        body.replace(/\b(?:nao|nem|sem|nunca)\b/gu, ' '),
      );
      const postfix = /\b(?:nao|nem)\s*$/u.test(body);
      if (stripped.environment && (postfix || !parsed.environment))
        deniedEnvironment = stripped.environment;
      if (
        stripped.weeklyFrequency !== null &&
        (postfix || parsed.weeklyFrequency === null)
      )
        deniedFrequency = stripped.weeklyFrequency;
    }
    const denies =
      deniedEnvironment !== undefined || deniedFrequency !== undefined;
    const thirdParty = THIRD_PARTY.test(body) && !SELF.test(body);
    clauses.push(
      Object.freeze({
        quote,
        text: body,
        parsed,
        deniedEnvironment,
        deniedFrequency,
        subject: thirdParty ? 'THIRD_PARTY' : 'SELF',
        polarity: denies ? 'NEGATED' : 'AFFIRMED',
        correction: correctNext || CORRECTION_MARKER.test(text),
      }),
    );
    correctNext = false;
  }
  return clauses;
}

export function requestFactClauses(
  message: string,
): readonly RequestFactClause[] {
  return Object.freeze(
    readClauses(message).map(({ quote, subject, polarity, correction }) =>
      Object.freeze({ quote, subject, polarity, correction }),
    ),
  );
}

export function interpretRequestFacts(message: string): InterpretedRequestFacts {
  const plain = declaredWorkoutProfileFacts(message);
  const read = readClauses(message);
  const clauses = requestFactClauses(message);
  const marked = read.some(
    (clause) =>
      clause.subject !== 'SELF' ||
      clause.polarity !== 'AFFIRMED' ||
      clause.correction,
  );
  if (!marked)
    return Object.freeze({ facts: plain, clauses, clauseAware: false });

  // Keep the customer's own affirmed clauses; a correction drops the earlier
  // clauses that stated the same field. The shared parser then reads the kept
  // text as a whole, preserving its own precedence and alternative rules.
  let kept: ReadClause[] = [];
  const deniedEnvironments = new Set<string>();
  const deniedFrequencies = new Set<number>();
  let environmentMentioned = false;
  let frequencyMentioned = false;
  for (let clause of read) {
    if (clause.subject !== 'SELF') continue;
    if (clause.deniedEnvironment) {
      deniedEnvironments.add(clause.deniedEnvironment);
      environmentMentioned = true;
    }
    if (clause.deniedFrequency !== undefined) {
      deniedFrequencies.add(clause.deniedFrequency);
      frequencyMentioned = true;
    }
    if (clause.polarity === 'NEGATED') continue;
    // "3 vezes, não, na verdade 4": a bare corrected number inherits the unit
    // of the value it corrects instead of being lost.
    const bare = /^(?:\d+|um|uma|dois|duas|tres|quatro|cinco|seis|sete)$/u.exec(
      clause.text,
    );
    if (
      clause.correction &&
      bare &&
      kept.some((earlier) => earlier.parsed.frequencyMentioned)
    ) {
      const text = `${bare[0]} vezes por semana`;
      clause = Object.freeze({
        ...clause,
        text,
        parsed: declaredWorkoutProfileFacts(text),
      });
    }
    if (clause.correction)
      kept = kept.filter(
        (earlier) =>
          !(
            (clause.parsed.environmentMentioned &&
              earlier.parsed.environmentMentioned) ||
            (clause.parsed.frequencyMentioned &&
              earlier.parsed.frequencyMentioned)
          ),
      );
    kept.push(clause);
  }
  const facts = declaredWorkoutProfileFacts(
    kept.map((clause) => clause.text).join(', '),
  );
  return Object.freeze({
    clauses,
    clauseAware: true,
    facts: Object.freeze({
      environment:
        facts.environment && !deniedEnvironments.has(facts.environment)
          ? facts.environment
          : undefined,
      environmentMentioned: environmentMentioned || facts.environmentMentioned,
      weeklyFrequency:
        facts.weeklyFrequency !== null &&
        !deniedFrequencies.has(facts.weeklyFrequency)
          ? facts.weeklyFrequency
          : null,
      frequencyMentioned: frequencyMentioned || facts.frequencyMentioned,
      equipmentRestricted: facts.equipmentRestricted,
      equipmentScope: facts.equipmentScope,
    }),
  });
}

/** The request names a beneficiary other than the customer ("pro meu filho"). */
export function requestIsForThirdParty(message: string): boolean {
  const folded = fold(message);
  return (
    /\b(?:para|pra|pro)\s+(?:a\s+|o\s+)?(?:minha|meu|minhas|meus|sua|seu)\s+(?:esposa|esposo|mulher|marido|namorad[oa]|noiv[oa]|filh[oa]s?|irmaos?|irmas?|mae|pai|amig[oa]s?|cliente|clientes|alun[oa]s?|vizinh[oa]|colega|prim[oa]|ti[oa]|avo|sogr[oa])\b|\b(?:para|pra)\s+(?:ele|ela|eles|elas)\b/u.test(
      folded,
    ) && !/\b(?:pra|para)\s+(?:mim|nos)\b/u.test(folded)
  );
}
