/**
 * A meal correction is a change to the recorded meal, never a new meal made of
 * the correction sentence. The interpreter proposes the change; these rules
 * verify it against the customer's words and the owned record.
 */
export type IntakeChange = {
  /** Literal span of the recorded meal; null adds a food. */
  readonly targetQuote: string | null;
  /** Literal span of the current message; null removes the recorded span. */
  readonly replacementQuote: string | null;
};

export type IntakeItem = {
  readonly foodQuote: string;
  readonly quantityQuote: string;
};

const NUMBER =
  '(?:\\d+(?:[.,]\\d+)?|um|uma|dois|duas|tres|três|quatro|cinco|seis|sete|oito|nove|dez|meio|meia)';
const UNIT =
  '(?:g|kg|gramas?|ml|l|litros?|colher(?:es)?|conchas?|copos?|xicaras?|xícaras?|fatias?|pedacos?|pedaços?|unidades?|porcao|porcoes|porção|porções|pratos?|escumadeiras?)';
const FILLER = new Set(
  'de da do das dos com e o a os as no na so só apenas somente mais um uma'.split(
    ' ',
  ),
);

export function foldIntake(value: string): string {
  return value
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLocaleLowerCase('pt-BR')
    .trim();
}

export function foodTokens(value: string): string[] {
  const quantity = new RegExp(`^(?:${NUMBER}|${UNIT})$`, 'u');
  return foldIntake(value)
    .split(/[^a-z0-9]+/u)
    .filter((word) => word && !FILLER.has(word) && !quantity.test(word))
    .map((word) => (word.length > 3 ? word.replace(/s$/u, '') : word));
}

const quantityOnly = (value: string) =>
  foodTokens(value).length === 0 &&
  new RegExp(NUMBER, 'iu').test(foldIntake(value));

export function parseIntakeChanges(
  value: unknown,
  text: string,
): IntakeChange[] | null {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) return null;
  const changes: IntakeChange[] = [];
  for (const entry of value) {
    if (typeof entry !== 'object' || !entry) return null;
    const { targetQuote, replacementQuote } = entry as Record<string, unknown>;
    const target =
      typeof targetQuote === 'string' && targetQuote.trim()
        ? targetQuote.trim()
        : null;
    const replacement =
      typeof replacementQuote === 'string' && replacementQuote.trim()
        ? replacementQuote.trim()
        : null;
    if (!target && !replacement) return null;
    // The replacement must be the customer's words, never invented.
    if (replacement && !text.includes(replacement)) return null;
    changes.push({ targetQuote: target, replacementQuote: replacement });
  }
  return changes;
}

/**
 * Without an explicit revision marker, a change is accepted only when the
 * message visibly refers to what is already recorded ("foi só um ovo"). A new
 * consumption report ("comi um ovo") is not a correction.
 */
export function groundedChanges(
  changes: readonly IntakeChange[],
  text: string,
): boolean {
  if (!changes.length) return false;
  const folded = foldIntake(text);
  const restrictive = /\b(?:so|apenas|somente|nao)\b/u.test(folded);
  if (
    /\b(?:comi|tomei|bebi|almocei|jantei|lanchei)\b/u.test(folded) &&
    !restrictive
  )
    return false;
  return changes.every(({ targetQuote, replacementQuote }) => {
    if (!targetQuote)
      return /\b(?:tambem|faltou|esqueci|junto|tinha|teve)\b/u.test(folded);
    if (!replacementQuote)
      return /\b(?:tira|tire|retira|retire|remove|remova|sem|nao (?:comi|tomei|bebi|teve|tinha|foi|era))\b/u.test(
        folded,
      );
    if (/\b(?:outro|outra|tambem|mais um|mais uma)\b/u.test(folded))
      return false;
    const before = foodTokens(targetQuote);
    const after = foodTokens(replacementQuote);
    if (quantityOnly(replacementQuote))
      return /\b(?:foi|foram|era|eram|so|apenas|somente)\b/u.test(folded);
    return after.some((token) => before.includes(token));
  });
}

const escape = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&');
const span = (value: string) =>
  new RegExp(`(?<![\\p{L}\\p{N}])${escape(value)}(?![\\p{L}\\p{N}])`, 'giu');

export class IntakeCorrectionError extends Error {}

/** Applies each change to the recorded meal, keeping every other food. */
export function applyIntakeChanges(
  description: string,
  previousItems: readonly IntakeItem[],
  changes: readonly IntakeChange[],
  newItems: readonly IntakeItem[],
): { description: string; items: IntakeItem[] } {
  let result = description;
  for (const { targetQuote, replacementQuote } of changes) {
    if (!targetQuote) {
      result = `${result.replace(/[\s.!]+$/u, '')}, ${replacementQuote!}`;
      continue;
    }
    const found = result.match(span(targetQuote));
    if (found?.length !== 1)
      throw new IntakeCorrectionError('INTAKE_CORRECTION_TARGET_NOT_FOUND');
    let replacement = replacementQuote ?? '';
    const amount = new RegExp(`(?<![\\p{L}])${NUMBER}(?![\\p{L}])`, 'iu');
    if (
      replacement &&
      quantityOnly(replacement) &&
      !quantityOnly(targetQuote) &&
      amount.test(targetQuote)
    )
      replacement = targetQuote.replace(amount, replacement);
    else if (
      replacement &&
      quantityOnly(targetQuote) &&
      !quantityOnly(replacement)
    )
      replacement = amount.exec(replacement)?.[0] ?? replacement;
    result = result.replace(span(targetQuote), () => replacement);
  }
  result = result
    .replace(/\s*,(?:\s*,)+/gu, ',')
    .replace(/,\s*e\s*(?=,|$)/giu, ',')
    .replace(/\s+e\s+(?=,|e\s|$)/giu, ' ')
    .replace(/(^|\s)(?:e|com)\s*,/giu, '$1')
    .replace(
      /(almocei|jantei|comi|lanchei|tomei|bebi)\s*(?:,|e\s)\s*/giu,
      '$1 ',
    )
    .replace(/(?<![\p{L}])(um|uma|1) (\p{L}{3,})s(?![\p{L}])/giu, '$1 $2')
    .replace(/\s+,/gu, ',')
    .replace(/\s{2,}/gu, ' ')
    .replace(/[\s,]+$/u, '')
    .trim();
  if (
    !foodTokens(result.replace(/\b(?:almocei|jantei|comi|lanchei)\b/giu, ''))
      .length
  )
    throw new IntakeCorrectionError('INTAKE_CORRECTION_EMPTIES_MEAL');
  const touched = changes.flatMap((change) => [
    ...foodTokens(change.targetQuote ?? ''),
    ...foodTokens(change.replacementQuote ?? ''),
  ]);
  const present = (item: IntakeItem) =>
    span(item.foodQuote).test(result) && span(item.quantityQuote).test(result);
  const kept = previousItems.filter(
    (item) =>
      !foodTokens(item.foodQuote).some((token) => touched.includes(token)) &&
      present(item),
  );
  return { description: result, items: [...kept, ...newItems] };
}

/** Recorded meal as the customer reads it, without the reporting verb. */
export function mealFoods(description: string): string {
  return description
    .replace(
      /^\s*(?:(?:hoje|ontem)\s+)?(?:eu\s+)?(?:(?:hoje|ontem)\s+)?(?:(?:no|na)\s+(?:almo[cç]o|jantar|lanche|caf[eé](?: da manh[aã])?)\s+)?(?:almocei|jantei|lanchei|comi|tomei|bebi)\s+(?:(?:hoje|ontem)\s+)?(?:(?:no|na)\s+(?:almo[cç]o|jantar|lanche|caf[eé](?: da manh[aã])?)\s+)?/iu,
      '',
    )
    .replace(/[\s.!]+$/u, '')
    .trim();
}

export const MEAL_LABELS = {
  BREAKFAST: 'café da manhã',
  LUNCH: 'almoço',
  DINNER: 'jantar',
  SNACK: 'lanche',
  UNKNOWN: 'refeição',
} as const;

export function mentionedMeal(text: string): keyof typeof MEAL_LABELS | null {
  const folded = foldIntake(text);
  const found = (
    [
      ['BREAKFAST', /\b(?:cafe da manha|no cafe|do cafe)\b/u],
      ['LUNCH', /\b(?:almoco|almocei)\b/u],
      ['DINNER', /\b(?:jantar|janta|jantei)\b/u],
      ['SNACK', /\b(?:lanche|lanchei)\b/u],
    ] as const
  ).filter(([, pattern]) => pattern.test(folded));
  return found.length === 1 ? found[0][0] : null;
}
