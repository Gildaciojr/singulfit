/**
 * B3 (23/10): quantity answers ("umas 4", "quarenta minutos", "3 não, 4",
 * "meia hora no máximo") read by a small grammar instead of one regex per
 * phrasing. The answer must consist only of: lead verbs, hedges, number
 * tokens (digits or Portuguese number words, compounds included), the unit
 * and correction markers. Any other word means it is not a bare quantity
 * answer, so "treino há 5 anos" never becomes a weekly frequency.
 */
const UNITS: Readonly<Record<string, number>> = {
  zero: 0, um: 1, uma: 1, dois: 2, duas: 2, tres: 3, quatro: 4, cinco: 5,
  seis: 6, sete: 7, oito: 8, nove: 9, dez: 10, onze: 11, doze: 12, treze: 13,
  quatorze: 14, catorze: 14, quinze: 15, dezesseis: 16, dezessete: 17,
  dezoito: 18, dezenove: 19,
};
const TENS: Readonly<Record<string, number>> = {
  vinte: 20, trinta: 30, quarenta: 40, cinquenta: 50, sessenta: 60,
  setenta: 70, oitenta: 80, noventa: 90, cem: 100, cento: 100,
};
const LEAD = new Set([
  'eu', 'treino', 'treinar', 'treinaria', 'consigo', 'posso', 'da', 'pra',
  'para', 'faco', 'sao', 'seria', 'tenho', 'vou', 'quero', 'acho', 'que',
  'devo', 'normalmente', 'geralmente', 'umas', 'uns', 'tipo', 'cerca', 'de',
  'aproximadamente', 'mais', 'ou', 'menos', 'no', 'maximo', 'minimo',
  'por', 'ai', 'volta', 'ate', 'so', 'apenas', 'tranquilo', 'uma', 'base',
  'lá', 'la', 'semana', 'na', 'pela', 'semanais', 'semanal',
]);
const CORRECTION = new Set(['nao', 'alias', 'melhor', 'verdade', 'corrigindo', 'quer', 'dizer']);
// "ou", "na", "de" also occur inside markers ("ou melhor", "na verdade").

export type QuantityUnit = 'PER_WEEK' | 'MINUTES' | 'COUNT';

interface Token {
  readonly kind: 'NUMBER' | 'UNIT' | 'CORRECTION' | 'FILLER';
  readonly value?: number;
  readonly unit?: 'TIMES' | 'MIN' | 'HOUR' | 'HALF';
}

function tokenize(text: string, unit: QuantityUnit): Token[] | undefined {
  const raw = text
    .replace(/(\d)\s*x\b/gu, '$1 x')
    .replace(/(\d)\s*h(?=\d|\b)/gu, '$1 h ')
    .replace(/(\d)\s*min\b/gu, '$1 min')
    .replace(/[,;:]/gu, ' , ')
    .split(/\s+/u)
    .filter(Boolean);
  const tokens: Token[] = [];
  for (let i = 0; i < raw.length; i += 1) {
    const t = raw[i];
    if (t === ',') {
      tokens.push({ kind: 'CORRECTION' });
      continue;
    }
    if (/^\d+$/u.test(t)) {
      tokens.push({ kind: 'NUMBER', value: Number(t) });
      continue;
    }
    if (t in TENS || t in UNITS) {
      // compounds: "quarenta e cinco", "vinte e duas"
      let value = TENS[t] ?? UNITS[t];
      if (t in TENS && raw[i + 1] === 'e' && raw[i + 2] && raw[i + 2] in UNITS) {
        value += UNITS[raw[i + 2]];
        i += 2;
      }
      // "uma"/"um" before "hora" is a number; before anything else a filler.
      if ((t === 'uma' || t === 'um') && !(raw[i + 1] && /^(?:hora|horas|h|vez)$/u.test(raw[i + 1])) && tokens.some((k) => k.kind === 'NUMBER')) {
        tokens.push({ kind: 'FILLER' });
        continue;
      }
      tokens.push({ kind: 'NUMBER', value });
      continue;
    }
    if (unit === 'PER_WEEK' && /^(?:x|vez|vezes|dia|dias)$/u.test(t)) {
      tokens.push({ kind: 'UNIT', unit: 'TIMES' });
      continue;
    }
    if (unit === 'MINUTES') {
      if (/^(?:min|mins|minuto|minutos)$/u.test(t)) {
        tokens.push({ kind: 'UNIT', unit: 'MIN' });
        continue;
      }
      if (/^(?:h|hr|hora|horas)$/u.test(t)) {
        tokens.push({ kind: 'UNIT', unit: 'HOUR' });
        continue;
      }
      if (t === 'meia') {
        tokens.push({ kind: 'UNIT', unit: 'HALF' });
        continue;
      }
    }
    if (CORRECTION.has(t)) {
      tokens.push({ kind: 'CORRECTION' });
      continue;
    }
    if (LEAD.has(t) || t === 'e') {
      tokens.push({ kind: 'FILLER' });
      continue;
    }
    return undefined; // a word outside the quantity grammar
  }
  return tokens;
}

/** Reads one quantity. Two quantities need a correction between them; the
 * corrected (last) one wins. Without a correction two values are ambiguous. */
export function quantityAnswer(text: string, unit: QuantityUnit): number | undefined {
  const tokens = tokenize(text, unit);
  if (!tokens) return undefined;
  const values: { value: number; correctedBefore: boolean }[] = [];
  let correction = false;
  for (let i = 0; i < tokens.length; i += 1) {
    const token = tokens[i];
    if (token.kind === 'CORRECTION') {
      if (values.length > 0) correction = true;
      continue;
    }
    if (unit === 'MINUTES' && token.kind === 'UNIT' && token.unit === 'HALF') {
      // "meia hora"
      if (tokens[i + 1]?.unit === 'HOUR') {
        values.push({ value: 30, correctedBefore: correction });
        correction = false;
        i += 1;
      }
      continue;
    }
    if (token.kind !== 'NUMBER') continue;
    let value = token.value ?? 0;
    if (unit === 'MINUTES') {
      const next = tokens[i + 1];
      if (next?.unit === 'HOUR') {
        value *= 60;
        i += 1;
        // "1h30", "uma hora e meia", "1 hora e 15"
        const after = tokens.slice(i + 1).find((k) => k.kind !== 'FILLER');
        if (after?.unit === 'HALF') {
          value += 30;
          i = tokens.indexOf(after, i + 1);
        } else if (after?.kind === 'NUMBER' && (after.value ?? 0) < 60) {
          value += after.value ?? 0;
          i = tokens.indexOf(after, i + 1);
          if (tokens[i + 1]?.unit === 'MIN') i += 1;
        }
      } else if (next?.unit === 'MIN') i += 1;
    }
    values.push({ value, correctedBefore: correction });
    correction = false;
  }
  if (values.length === 0) return undefined;
  if (values.length === 1) return values[0].value;
  const last = values[values.length - 1];
  return last.correctedBefore ? last.value : undefined;
}
