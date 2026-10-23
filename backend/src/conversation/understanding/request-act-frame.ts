/**
 * B3 (23/10): request-act frame for an initial turn.
 *
 * The keyword policies recognise fixed phrasings ("gere um treino"). Customers
 * also ask with other verbs, polite questions, typos and no canonical verb.
 * This module reads the *structure* of the turn instead of phrase lists:
 *
 *  1. lexical repair — tokens one edit away from a closed domain lexicon
 *     ("trino", "treinu", "academa") are mapped to it, guarded by the family's
 *     legitimate inflections so real words are never rewritten;
 *  2. act frame — the verb governing the plan object is classified by its
 *     morphology (create / read / update), the determiner between them
 *     separates "me passa UM treino" (create) from "me passa O treino" (read),
 *     and a modal question addressed to the coach ("pode…?", "consegue…?") is a
 *     polite request while "posso…?", "como…?" stay questions;
 *  3. polarity — a refused or negated act never yields an effect.
 *
 * It only proposes an operation; authorization, ownership and the third-party
 * veto remain with their policies.
 */
import { hasWorkoutEffectRefusal } from './planning-request-polarity.policy';

export type RequestAct = 'CREATE' | 'READ' | 'UPDATE' | 'NONE';
export type RequestObject = 'WORKOUT' | 'DIET' | 'BOTH' | null;

export interface RequestActFrame {
  readonly act: RequestAct;
  readonly object: RequestObject;
  readonly verb: string | null;
  readonly determiner: 'INDEFINITE' | 'DEFINITE' | 'NONE';
  readonly politeQuestion: boolean;
  /** The folded text after lexical repair (used by the frame only). */
  readonly repaired: string;
}

const fold = (value: string) =>
  value
    .normalize('NFD')
    .replace(/\p{Diacritic}/gu, '')
    .toLocaleLowerCase('pt-BR')
    .replace(/[^\p{L}\p{N}\s?]/gu, ' ')
    .replace(/\s+/gu, ' ')
    .trim();

/** Canonical domain nouns with the inflections that must never be "repaired". */
const LEXICON: ReadonlyArray<{ word: string; family: RegExp }> = [
  {
    word: 'treino',
    family:
      /^trein(?:o|os|a|as|ar|e|em|ei|ou|am|amos|ando|ado|ados|ador|adora|amento|aria)$/u,
  },
  { word: 'ficha', family: /^fich(?:a|as|inha)$/u },
  { word: 'dieta', family: /^diet(?:a|as|ista|etico|etica)$/u },
  { word: 'academia', family: /^academi(?:a|as)$/u },
  { word: 'cardapio', family: /^cardapi(?:o|os)$/u },
  { word: 'musculacao', family: /^musculac(?:ao|oes)$/u },
  { word: 'crossfit', family: /^crossfit$/u },
];

function damerauAtMostOne(a: string, b: string): boolean {
  if (a === b) return true;
  if (Math.abs(a.length - b.length) > 1) return false;
  let i = 0;
  while (i < a.length && i < b.length && a[i] === b[i]) i += 1;
  const restA = a.slice(i + 1);
  const restB = b.slice(i + 1);
  if (a.length === b.length)
    return (
      restA === restB || // substitution
      (a[i] === b[i + 1] && a[i + 1] === b[i] && a.slice(i + 2) === b.slice(i + 2)) // transposition
    );
  return a.length > b.length
    ? a.slice(i + 1) === b.slice(i) // deletion from a
    : a.slice(i) === b.slice(i + 1); // insertion into a
}

/** Maps a token one edit away from a domain noun, never a legitimate word. */
export function repairDomainToken(token: string): string {
  if (token.length < 5) return token;
  for (const { family } of LEXICON) {
    if (family.test(token)) return token;
  }
  for (const { word } of LEXICON) {
    if (token[0] === word[0] && damerauAtMostOne(token, word)) return word;
  }
  return token;
}

export function repairDomainTypos(text: string): string {
  return fold(text)
    .split(' ')
    .map((token) => (token.endsWith('?') ? `${repairDomainToken(token.slice(0, -1))}?` : repairDomainToken(token)))
    .join(' ');
}

// Imperative / infinitive / present forms only: a past form ("montei",
// "troquei", "mandei") reports something done, it does not request an effect.
const CREATE_VERB =
  /^(?:ger(?:a|e|ar|em|ando)|cri(?:a|e|ar|em|ando)|mont|mont(?:a|e|ar|em|ando)|elabor(?:a|e|ar)|prepar(?:a|e|ar)|organiz(?:a|e|ar)|arrum(?:a|e|ar)|fa(?:z|ca|zer|zendo)|desenvolv(?:a|e|er)|program(?:a|e|ar)|planej(?:a|e|ar)|bol(?:a|e|ar)|refa(?:z|ca|zer))$/u;
const READ_VERB =
  /^(?:mand(?:a|e|ar)|envi(?:a|e|ar)|reenvi(?:a|e|ar)|mostr(?:a|e|ar)|repet(?:e|ir)|repit(?:a)|lembr(?:a|e|ar)|ver|exib(?:a|e|ir)|cade)$/u;
const UPDATE_VERB =
  /^(?:tro(?:ca|que|car|quem|cam)|mud(?:a|e|ar)|alter(?:a|e|ar)|substitu(?:i|a|e|ir)|tir(?:a|e|ar)|remov(?:a|e|er)|ajust(?:a|e|ar)|adapt(?:a|e|ar)|inclu(?:i|a|ir)|adicion(?:a|e|ar)|coloc(?:a|e|ar))$/u;
const AMBIGUOUS_VERB = /^(?:pass(?:a|e|ar))$/u;

const WORKOUT_NOUN = /^(?:treinos?|fichas?|musculacao|crossfit)$/u;
const DIET_NOUN = /^(?:dietas?|cardapios?)$/u;
const INDEFINITE = new Set(['um', 'uma', 'uns', 'umas', 'novo', 'nova', 'outro', 'outra', 'algo', 'alguma', 'algum']);
const DEFINITE = new Set(['o', 'a', 'os', 'as', 'meu', 'minha', 'meus', 'minhas', 'esse', 'essa', 'este', 'esta', 'aquele', 'aquela', 'seu', 'sua', 'do', 'da']);
const CLITIC_OR_FILLER = new Set(['me', 'pra', 'pro', 'para', 'mim', 'por', 'favor', 'pf', 'pfv', 'ai', 'voce', 'vc', 'de', 'd', 'um', 'uma', 'novo', 'nova', 'plano', 'so', 'logo', 'rapidinho']);

/** "pode/consegue/poderia/tem como (você)…?" asks the coach to act. */
const POLITE_REQUEST =
  /^(?:(?:e|ai|oi|ola)\s+)?(?:(?:voce|vc)\s+)?(?:pode|podes|poderia|consegue|conseguiria|tem como|da para voce|da pra voce|bora|vamos)\b/u;
/** "posso/devo/como/por que…?" asks for guidance, not an effect. */
const GUIDANCE_QUESTION =
  /^(?:(?:e|ai)\s+)?(?:posso|devo|como|por que|porque|pq|sera que|vale a pena|e bom|faz mal|quanto|quantos|quantas|quando)\b/u;

function objectOf(tokens: readonly string[], text: string): RequestObject {
  const workout =
    tokens.some((t) => WORKOUT_NOUN.test(t)) || /\bplano de treino\b/u.test(text);
  const diet =
    tokens.some((t) => DIET_NOUN.test(t)) || /\bplano alimentar\b/u.test(text);
  if (workout && diet) return 'BOTH';
  if (workout) return 'WORKOUT';
  if (diet) return 'DIET';
  return null;
}

const PRONOUN_SUBJECT = new Set(['ele', 'ela', 'eles', 'elas', 'voces', 'eu']);
function thirdPersonSubjectBefore(tokens: readonly string[], verbIndex: number): boolean {
  for (let j = 0; j < verbIndex; j += 1) {
    const t = tokens[j];
    if (PRONOUN_SUBJECT.has(t) && t !== 'eu') return true;
    if (
      (t === 'meu' || t === 'minha') &&
      tokens[j + 1] &&
      !WORKOUT_NOUN.test(tokens[j + 1]) &&
      !DIET_NOUN.test(tokens[j + 1]) &&
      tokens[j + 1] !== 'plano'
    )
      return true;
  }
  return false;
}

const NONE = (repaired: string, politeQuestion = false): RequestActFrame =>
  Object.freeze({
    act: 'NONE',
    object: null,
    verb: null,
    determiner: 'NONE',
    politeQuestion,
    repaired,
  });

export function requestActFrame(text: string | undefined): RequestActFrame {
  const repaired = repairDomainTypos(text ?? '');
  if (!repaired) return NONE(repaired);
  const question = repaired.includes('?');
  const plain = repaired.replace(/\?/gu, ' ').replace(/\s+/gu, ' ').trim();
  const politeQuestion = POLITE_REQUEST.test(plain);
  if (hasWorkoutEffectRefusal(text ?? '') || hasWorkoutEffectRefusal(plain))
    return NONE(repaired, politeQuestion);
  if (GUIDANCE_QUESTION.test(plain)) return NONE(repaired, politeQuestion);
  const tokens = plain.split(' ');
  const object = objectOf(tokens, plain);

  // "cadê / qual (é) meu treino…", "o que eu treino hoje"
  if (
    object &&
    /^(?:e\s+)?(?:cade|qual|quais)\b(?:\s+(?:e|eh|sao|seria))?\s+(?:o|a|os|as|meu|minha|meus|minhas)\b/u.test(plain)
  )
    return frame('READ', object, tokens[0], 'DEFINITE');

  // Find the plan object, or, for an update, any determined complement.
  const objectIndex = tokens.findIndex(
    (t) => WORKOUT_NOUN.test(t) || DIET_NOUN.test(t) || t === 'plano',
  );
  for (let i = 0; i < tokens.length; i += 1) {
    const verb = tokens[i];
    const kind = CREATE_VERB.test(verb)
      ? 'CREATE'
      : READ_VERB.test(verb)
        ? 'READ'
        : UPDATE_VERB.test(verb)
          ? 'UPDATE'
          : AMBIGUOUS_VERB.test(verb)
            ? 'AMBIGUOUS'
            : null;
    if (!kind) continue;
    if (i > 0 && /^(?:nao|nem|nunca|sem)$/u.test(tokens[i - 1]))
      return NONE(repaired, politeQuestion);
    // A narrated third-person subject ("ela monta o treino dela") is not a
    // request addressed to the coach.
    if (thirdPersonSubjectBefore(tokens, i)) return NONE(repaired, politeQuestion);
    // A plain question ("trocar o arroz faz diferença?") asks for guidance;
    // only a polite request or a read of the current plan carries an effect.
    if (question && !politeQuestion && kind !== 'READ') continue;

    if (kind === 'UPDATE') {
      // An update needs a determined complement right after the verb
      // ("troca o treino de quarta", "substitui o agachamento").
      const next = tokens[i + 1] ?? '';
      const after = tokens[i + 2] ?? '';
      if (!(DEFINITE.has(next) && after) && !(objectIndex > i)) continue;
      return frame('UPDATE', object, verb, 'DEFINITE');
    }
    if (objectIndex < 0 || objectIndex < i) {
      // "monta algo pra mim" after a declared wish to train
      if (
        kind === 'CREATE' &&
        /\b(?:algo|alguma coisa)\b/u.test(plain) &&
        /\btreinar\b/u.test(plain)
      )
        return frame('CREATE', 'WORKOUT', verb, 'INDEFINITE');
      continue;
    }
    // Only fillers/clitics/determiners may sit between verb and object.
    const between = tokens.slice(i + 1, objectIndex);
    if (between.length > 4) continue;
    if (!between.every((t) => CLITIC_OR_FILLER.has(t) || DEFINITE.has(t) || INDEFINITE.has(t)))
      continue;
    const determiner = between.some((t) => INDEFINITE.has(t))
      ? 'INDEFINITE'
      : between.some((t) => DEFINITE.has(t))
        ? 'DEFINITE'
        : 'NONE';
    const again = /\b(?:de novo|novamente|outra vez|atual|de hoje|de amanha)\b/u.test(plain);
    if (kind === 'CREATE') return frame('CREATE', object, verb, determiner);
    if (kind === 'READ')
      return frame(
        determiner === 'INDEFINITE' && !again ? 'CREATE' : 'READ',
        object,
        verb,
        determiner,
      );
    // "passa": an indefinite object is a new plan, a definite one the current.
    return frame(
      determiner === 'INDEFINITE' ? 'CREATE' : 'READ',
      object,
      verb,
      determiner,
    );
  }
  return NONE(repaired, politeQuestion);

  function frame(
    act: RequestAct,
    obj: RequestObject,
    verb: string,
    determiner: RequestActFrame['determiner'],
  ): RequestActFrame {
    return Object.freeze({ act, object: obj, verb, determiner, politeQuestion, repaired });
  }
}

/**
 * "minha esposa monta o treino dela", "ela faz o treino de manhã": the first
 * act verb has a narrated third-person subject, so the turn reports what
 * someone else does instead of asking the coach for an effect.
 */
export function narratedThirdPersonAct(text: string | undefined): boolean {
  const tokens = repairDomainTypos(text ?? '')
    .replace(/\?/gu, ' ')
    .split(/\s+/u)
    .filter(Boolean);
  const verbIndex = tokens.findIndex(
    (t) =>
      CREATE_VERB.test(t) ||
      READ_VERB.test(t) ||
      UPDATE_VERB.test(t) ||
      AMBIGUOUS_VERB.test(t),
  );
  if (verbIndex <= 0) return false;
  const before = tokens.slice(0, verbIndex);
  if (before.some((t) => t === 'voce' || t === 'vc' || t === 'pode' || t === 'consegue'))
    return false;
  return thirdPersonSubjectBefore(tokens, verbIndex);
}
