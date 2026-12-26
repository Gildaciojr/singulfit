import { ActivityLevel } from '@prisma/client';
import { ACTIVATION_ONBOARDING_ACTIVITY_KEYWORDS } from '../../activation/activation-onboarding.constants';

export const fitnessDetails = [
  'BIRTH_DATE',
  'HEIGHT',
  'CURRENT_WEIGHT',
  'TARGET_WEIGHT',
  'SEX',
  'ACTIVITY_LEVEL',
] as const;
export type FitnessDetail = (typeof fitnessDetails)[number];
export function isFitnessDetail(field: string): field is FitnessDetail {
  return fitnessDetails.some((detail) => field === detail);
}

export function readFitnessDetail(
  field: FitnessDetail,
  answer: string,
): string | undefined {
  const text = answer
    .trim()
    .toLowerCase()
    .normalize('NFD')
    .replace(/\p{M}/gu, '');
  if (field === 'ACTIVITY_LEVEL') {
    const levels = Object.values(ActivityLevel).filter(
      (level) =>
        text === level.toLowerCase() ||
        ACTIVATION_ONBOARDING_ACTIVITY_KEYWORDS[level].some((word) =>
          (' ' + text + ' ').includes(' ' + word + ' '),
        ),
    );
    return levels.length === 1 ? levels[0] : undefined;
  }
  if (field === 'SEX') {
    if (
      /^(?:(?:eu )?sou (?:um |uma )?)?(?:mulher|feminino|female|f)$/.test(text)
    )
      return 'FEMALE';
    if (/^(?:(?:eu )?sou (?:um |uma )?)?(?:homem|masculino|male|m)$/.test(text))
      return 'MALE';
    return undefined;
  }
  if (field === 'BIRTH_DATE') {
    const local = /^(?:nasci (?:em )?)?(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(
      text,
    );
    const iso = local
      ? [local[3], local[2].padStart(2, '0'), local[1].padStart(2, '0')].join(
          '-',
        )
      : text;
    if (!/^\d{4}-\d\d-\d\d$/.test(iso)) return undefined;
    const date = new Date(iso);
    return Number.isFinite(+date) &&
      date.toISOString().slice(0, 10) === iso &&
      +date <= Date.now()
      ? iso
      : undefined;
  }
  const match =
    /^(?:(?:eu )?(?:tenho|peso|quero chegar (?:a|aos)|estou com)\s+)?(\d+(?:[.,]\d{1,2})?)\s*(kg|quilos?|m|metros?|cm|centimetros?)?(?: de altura)?$/.exec(
      text,
    );
  if (!match) return undefined;
  const n = Number(match[1].replace(',', '.'));
  if (field === 'HEIGHT') {
    if (match[2] && !/^(m|cm|metros?|centimetros?)$/.test(match[2]))
      return undefined;
    const cm = Number(
      (
        n *
        (/^(m|metros?)$/.test(match[2] ?? '') || (!match[2] && n < 3) ? 100 : 1)
      ).toFixed(2),
    );
    return Number.isInteger(cm) && cm >= 120 && cm <= 230
      ? String(cm)
      : undefined;
  }
  return (!match[2] || /^(kg|quilos?)$/.test(match[2])) && n >= 30 && n <= 300
    ? String(n)
    : undefined;
}
