/**
 * "de novo", "outra vez", "mais uma vez" and "novamente" ask to repeat something
 * already sent; they never ask for a new plan. Expects folded text (lowercase,
 * without diacritics). "um treino novo" or "outro plano" are left untouched.
 */
export function withoutRepeatCues(folded: string): string {
  return folded
    .replace(/\b(?:de novo|outra vez|mais uma vez|novamente)\b/gu, ' ')
    .replace(/\s+/gu, ' ')
    .trim();
}
