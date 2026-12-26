/**
 * One reading of what a customer says about food restrictions, shared by the
 * onboarding answers, the profile recognizer and the conversation, so the same
 * statement in other words reaches the same result. Nothing here is recorded
 * without the customer's confirmation.
 */
export type RestrictionKind = 'ALLERGY' | 'INTOLERANCE';
export type RestrictionStatement = Readonly<{
  kind: RestrictionKind;
  /** Empty when the customer did not say which food. */
  foods: readonly string[];
  /** The statement came as a reason to swap these foods. */
  substitution: boolean;
}>;

/** Keeps the length, so matches on the folded text slice the original. */
function fold(text: string): string {
  return [...text.normalize('NFC')]
    .map((char) => char.normalize('NFD')[0].toLowerCase())
    .join('');
}
function clean(text: string): string {
  return text
    .normalize('NFC')
    .trim()
    .replace(/[.!\s]+$/u, '')
    .replace(
      /^(?:e\s+)?(?:quero que (?:voc[eê]\s+)?lembre(?:\s+de)? que|lembre que|salve no meu perfil que)\s+/iu,
      '',
    )
    .replace(
      /^(?:(?:oi|ola|olha|ah|e|mas|entao|então|so pra avisar|só pra avisar|lembrando)(?:\s+que)?[,:]?\s+)+/iu,
      '',
    );
}

const HEDGE = /\b(?:talvez|acho|nao sei|sera|pode ser)\b/u;
const ABSENCE_CAVEAT =
  /^(?:(?:que eu saiba|ate onde (?:eu )?sei|pelo que (?:eu )?sei)[, ]+(?:eu )?(?:nao|nenhuma?)(?: (?:tenho|possuo))?(?: nenhuma?)?(?: (?:alergias?|intolerancias?|restric(?:ao|oes))(?: alimentar(?:es)?)?)?|nao[, ]+que eu saiba(?: nao)?)$/u;

/** "que eu saiba não": no known allergy, which is not a confirmed absence. */
export function isCaveatedAbsence(text: string): boolean {
  return ABSENCE_CAVEAT.test(fold(clean(text)));
}

/** "não, só não gosto de leite": a taste, explicitly not an allergy. */
export function preferenceOnly(
  text: string,
): Readonly<{ food: string; deniesAllergy: boolean }> | null {
  const source = clean(text);
  const folded = fold(source);
  const match =
    /^(?<denial>(?:nao|nao e alergia|alergia nao|nao tenho alergia)[,.;:!]?\s+)?(?:e\s+)?(?:(?:eu\s+)?(?:so|apenas)\s+(?:que\s+)?(?:eu\s+)?)?nao (?:gosto|curto)(?: muito)? (?:de |do |da )?(?<food>[a-z][a-z0-9 -]{0,60})$/u.exec(
      folded,
    );
  if (!match?.groups) return null;
  const hedged = /\b(?:so|apenas)\b/u.test(folded);
  const denial = Boolean(match.groups.denial);
  if (!hedged && !denial) return null;
  return {
    food: source.slice(source.length - match.groups.food.length),
    deniesAllergy: denial,
  };
}

function foodList(value: string): readonly string[] | null {
  const foods = value
    .split(/\s*,\s*|\s+e\s+/iu)
    .map((item) => item.replace(/^(?:o|a|os|as)\s+/iu, '').trim())
    .filter(Boolean);
  return foods.length &&
    !value.includes(';') &&
    foods.every(
      (food) =>
        food.length <= 120 &&
        food.split(/\s+/u).length <= 4 &&
        !/\b(?:nao|mas|porque|quando|hoje|que|minha?|meu|tambem|alergi\w*|alergic\w*|intoler\w*|gosto|prefiro|evito)\b/u.test(
          fold(food),
        ),
    )
    ? foods
    : null;
}

/** A first person allergy or intolerance statement, however it was phrased. */
export function restrictionStatement(
  text: string,
): RestrictionStatement | null {
  if (text.includes('?')) return null;
  const source = clean(text);
  const folded = fold(source);
  if (HEDGE.test(folded)) return null;
  const kindOf = (value: string): RestrictionKind =>
    value.startsWith('intoler') ? 'INTOLERANCE' : 'ALLERGY';
  const have =
    '(?:eu )?(?:tambem )?(?:(?:tenho|possuo)(?: uma)?(?: forte)? (?<noun>alergia|intolerancia)|(?:sou|fico)(?: muito| bem)? (?<adjective>alergic[oa]|intolerante))';
  const declared = new RegExp(
    `^${have}(?: alimentar)?(?: (?:a|ao|aos|as|de) (?<food>.+))?$`,
    'u',
  ).exec(folded);
  if (declared?.groups) {
    const { noun, adjective, food } = declared.groups;
    const foods = food
      ? foodList(source.slice(source.length - food.length))
      : [];
    return foods
      ? { kind: kindOf(noun ?? adjective), foods, substitution: false }
      : null;
  }
  const swap = new RegExp(
    `^(?:(?:pode|quero|preciso) )?(?:troca|troque|trocar|tira|tire|tirar|substitui|substitua|substituir|muda|mude|mudar) (?:o |a |os |as )?(?<swapped>[a-z][a-z0-9 -]{0,60}?) (?:porque|pois|que|por que) ${have}(?: (?:a|ao|aos|as|de) (?<food>.+))?$`,
    'u',
  ).exec(folded);
  if (!swap?.groups) return null;
  const { noun, adjective, food, swapped } = swap.groups;
  const at = folded.indexOf(swapped);
  const foods = foodList(
    food
      ? source.slice(source.length - food.length)
      : source.slice(at, at + swapped.length),
  );
  return foods
    ? { kind: kindOf(noun ?? adjective), foods, substitution: true }
    : null;
}

/** The answer to "which food?": only names, nothing else. */
export function namedFoods(text: string): readonly string[] | null {
  const source = clean(text).replace(/^(?:(?:é|e|a|ao|de)\s+)+/iu, '');
  if (
    text.includes('?') ||
    /^(?:sim|nao|não|nenhum[a]?|ok|certo)\b/iu.test(source) ||
    !/^[\p{L}][\p{L} ,-]{1,80}$/u.test(source)
  )
    return null;
  return foodList(source);
}

function join(items: readonly string[]): string {
  return items.length > 1
    ? `${items.slice(0, -1).join(', ')} e ${items[items.length - 1]}`
    : (items[0] ?? '');
}
export const WHICH_FOOD_QUESTION =
  'A qual alimento é a alergia ou intolerância? Me diga o nome para eu registrar certo.';
export function restrictionQuestion(statement: RestrictionStatement): string {
  if (!statement.foods.length) return WHICH_FOOD_QUESTION;
  const what = statement.kind === 'ALLERGY' ? 'alergia' : 'intolerância';
  const lead = statement.substitution
    ? `Entendi que você quer a troca por causa de ${what}. `
    : '';
  return `${lead}Confirma que você tem ${what} a ${join(statement.foods)}? Responda “sim” para eu registrar ou “não” se não for isso. Até lá, evite esse alimento.`;
}
