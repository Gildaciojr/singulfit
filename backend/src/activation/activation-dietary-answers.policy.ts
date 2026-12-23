import { CoachProfileAcquisitionField as Field } from '@prisma/client';
import { CoachProfileFieldRegistryService } from '../context/profile-acquisition/coach-profile-field-registry.service';
import { ProfileAnswerRecognizerService } from '../context/profile-acquisition/profile-answer-recognizer.service';
import type { ActivationOnboardingDietaryState } from './activation-onboarding.types';
import { isSemanticFoodTerm } from '../context/food-preference-policy';
import {
  isCaveatedAbsence,
  preferenceOnly,
  restrictionStatement,
} from '../context/dietary-statement.policy';

/** Drafts use the canonical sensitive-field recognizer; nothing is confirmed by inference. */
export class ActivationDietaryAnswersPolicy {
  private readonly registry = new CoachProfileFieldRegistryService();
  private readonly recognizer = new ProfileAnswerRecognizerService(
    this.registry,
  );

  empty(): ActivationOnboardingDietaryState {
    return {
      status: 'UNKNOWN',
      allergies: [],
      intolerances: [],
      avoidedFoods: [],
      otherRestrictions: [],
      rawRestrictions: [],
      specifiedCategories: [],
      allergiesExplicit: false,
      returnState: null,
    };
  }

  /** "não sei", "talvez", "acho que não": the answer needs a short clarification. */
  isAmbiguous(text: string): boolean {
    return /^(?:nao sei|sei la|talvez|acho que|nao tenho certeza|nao lembro|nao me lembro)\b/u.test(
      this.fold(text).replace(/[.!?]+$/u, ''),
    );
  }

  /** A first declaration that only states absence (no named item in any category). */
  isDeclaredAbsence(draft: ActivationOnboardingDietaryState): boolean {
    return (
      draft.status === 'CONFIRMATION_PENDING' &&
      draft.specifiedCategories.length > 0 &&
      draft.rawRestrictions.length === 0 &&
      draft.allergies.length === 0 &&
      draft.intolerances.length === 0 &&
      draft.avoidedFoods.length === 0 &&
      draft.otherRestrictions.length === 0
    );
  }

  confirmation(text: string) {
    return this.recognizer.recognizeConfirmation(text).disposition;
  }

  isCorrection(text: string): boolean {
    return (
      /^(?:(?:corrigindo|quero corrigir|correção|correcao|na verdade)\b|n[aã]o[,.:!])/iu.test(
        text.trim(),
      ) && /alerg|intoler|restri|prefiro|evit|gosto/iu.test(text)
    );
  }

  read(text: string): ActivationOnboardingDietaryState | null {
    if (isCaveatedAbsence(text))
      return {
        ...this.empty(),
        status: 'CONFIRMATION_PENDING',
        specifiedCategories: /intoler/iu.test(text)
          ? ['intolerances']
          : ['allergies', 'intolerances', 'avoidedFoods', 'otherRestrictions'],
        allergiesExplicit: !/intoler/iu.test(text),
        absenceCaveat: true,
      };
    const taste = preferenceOnly(text);
    if (taste)
      return {
        ...this.empty(),
        status: 'CONFIRMATION_PENDING',
        avoidedFoods: [taste.food],
        rawRestrictions: [text.trim()],
        specifiedCategories: taste.deniesAllergy
          ? ['allergies', 'avoidedFoods']
          : ['avoidedFoods'],
        allergiesExplicit: taste.deniesAllergy,
      };
    const statement = restrictionStatement(text);
    if (statement?.foods.length) {
      const allergy = statement.kind === 'ALLERGY';
      const names = this.recognize(
        allergy ? Field.ALLERGIES : Field.FOOD_INTOLERANCES,
        text,
      );
      if (names?.length && names.every((name) => isSemanticFoodTerm(name)))
        return {
          ...this.empty(),
          status: 'CONFIRMATION_PENDING',
          ...(allergy
            ? { allergies: [...names], allergiesExplicit: true }
            : { intolerances: [...names] }),
          rawRestrictions: [text.trim()],
          specifiedCategories: [allergy ? 'allergies' : 'intolerances'],
        };
    }
    const clean = text
      .trim()
      .replace(
        /^(?:(?:corrigindo|quero corrigir|correção|correcao|na verdade)\s*[:,]?\s*|n[aã]o[,.:!]\s*(?:na verdade\s+)?(?=\S))/iu,
        '',
      )
      .replace(/[.!]+$/u, '')
      .trim();
    const normalized = this.fold(clean);
    const draft = this.empty();
    draft.status = 'CONFIRMATION_PENDING';
    if (/^(?:sim|tenho|possuo|claro)$/u.test(normalized)) {
      return { ...draft, status: 'DETAILS_REQUIRED' };
    }
    // "não tenho alergia nem restrição", "nenhuma alergia ou restrição",
    // "sem alergia e sem restrição": an explicit absence for every named category.
    const combinedAbsence =
      /^(?:(?:eu )?(?:nao tenho|nao possuo)|sem|nenhuma?)\s+(?:nenhuma?\s+)?(?:alergias?|restric(?:ao|oes)(?: alimentar(?:es)?)?|intoleranc(?:ia|ias)(?: alimentar(?:es)?)?)(?:\s+(?:nem|ou|e)\s+(?:sem\s+|nenhuma?\s+)?(?:alergias?|restric(?:ao|oes)(?: alimentar(?:es)?)?|intoleranc(?:ia|ias)(?: alimentar(?:es)?)?))+$/u;
    if (combinedAbsence.test(normalized)) {
      draft.specifiedCategories = /restric/u.test(normalized)
        ? ['allergies', 'intolerances', 'avoidedFoods', 'otherRestrictions']
        : [
            ...(/alerg/u.test(normalized) ? (['allergies'] as const) : []),
            ...(/intoler/u.test(normalized) ? (['intolerances'] as const) : []),
          ];
      draft.allergiesExplicit = draft.specifiedCategories.includes('allergies');
      return draft;
    }
    const absence = this.recognize(Field.ALLERGIES, clean);
    if (
      absence?.length === 0 ||
      /^(?:nenhuma?|sem|nao tenho)(?: restric(?:ao|oes)(?: alimentar(?:es)?)?)?$/u.test(
        normalized,
      )
    ) {
      draft.specifiedCategories = /alerg/u.test(normalized)
        ? ['allergies']
        : ['allergies', 'intolerances', 'avoidedFoods', 'otherRestrictions'];
      draft.allergiesExplicit = true;
      return draft;
    }
    if (this.recognize(Field.FOOD_INTOLERANCES, clean)?.length === 0) {
      draft.specifiedCategories = ['intolerances'];
      return draft;
    }
    if (
      !clean ||
      clean.includes('?') ||
      this.recognizer.isIndependentCommand(clean) ||
      /\b(?:talvez|acho|duvida|depois|mais tarde|nao sei|mudar de assunto)\b/u.test(
        normalized,
      )
    )
      return null;
    if (clean.length > 1000) return null;

    const body = clean.replace(
      /^(?:corrigindo|quero corrigir|correção|correcao|na verdade)\s*[:,]?\s*/iu,
      '',
    );
    const segments = body.split(
      /[,;.]+|\s+e\s+(?=(?:tenho|possuo|sou|n[aã]o|prefiro|evito|alerg|intoler))/iu,
    );
    let kind:
      | 'allergies'
      | 'intolerances'
      | 'avoidedFoods'
      | 'otherRestrictions'
      | null = null;
    for (const segment of segments) {
      const part = segment.trim();
      if (!part) continue;
      const folded = this.fold(part);
      let names: readonly string[] | undefined;
      if (
        /^(?:(?:eu )?(?:tenho|possuo) )?alerg|^(?:eu )?sou alergic/u.test(
          folded,
        )
      ) {
        kind = 'allergies';
        names = this.recognize(Field.ALLERGIES, part);
      } else if (
        /^(?:(?:eu )?(?:tenho|possuo) )?intoler|^(?:eu )?sou intolerante /u.test(
          folded,
        )
      ) {
        kind = 'intolerances';
        // "sou intolerante a X" is the same declaration as "tenho intolerância a X".
        names = this.recognize(
          Field.FOOD_INTOLERANCES,
          part.replace(
            /^(?:eu\s+)?sou\s+intolerante\s+(?:a|à|ao|aos|as|às)\s+/iu,
            'tenho intolerância a ',
          ),
        );
      } else if (/^(?:nao gosto de|prefiro evitar|evito) /u.test(folded)) {
        kind = 'avoidedFoods';
        names = this.list(
          part.replace(/^(?:n[aã]o gosto de|prefiro evitar|evito)\s+/iu, ''),
        );
      } else if (/^(?:(?:eu )?tenho )?restric/u.test(folded)) {
        kind = 'otherRestrictions';
        names = this.list(
          part.replace(
            /^(?:(?:eu )?tenho\s+)?restri[cç][aã]o(?: alimentar)?\s+(?:a|ao|à)\s+/iu,
            '',
          ),
        );
      } else if (
        /^(?:amendoim|camar[aã]o|leite|ovo|ovos|soja|peixe|castanha|nozes|gl[uú]ten|lactose)(?:\s+e\s+(?:amendoim|camar[aã]o|leite|ovo|ovos|soja|peixe|castanha|nozes|gl[uú]ten|lactose))*$/iu.test(
          part,
        )
      ) {
        // Unlabelled foods are drafts, never a clinical declaration until confirmed.
        kind ??= /lactose|gluten/u.test(folded)
          ? 'otherRestrictions'
          : 'allergies';
        names = this.list(part);
      }
      if (
        !names?.length ||
        names.some((name) => !isSemanticFoodTerm(name)) ||
        names.some((name) => name.length > 120) ||
        this.list(part).some((item) => item.length > 120)
      )
        return null;
      draft[kind ?? 'otherRestrictions'].push(...names);
      if (kind && !draft.specifiedCategories.includes(kind))
        draft.specifiedCategories.push(kind);
      if (kind === 'allergies') draft.allergiesExplicit = true;
      draft.rawRestrictions.push(part);
    }
    if (draft.rawRestrictions.length === 0) return null;
    return draft;
  }

  prompt(draft: ActivationOnboardingDietaryState): string {
    if (draft.removalCandidates?.length)
      return `Você tinha registrado alergia a ${this.join(draft.removalCandidates)}. Posso remover? Responda “sim” para remover ou “não” para manter.`;
    if (draft.status === 'DETAILS_REQUIRED')
      return 'Quais são as alergias ou restrições? Pode me dizer os nomes e indicar se é alergia, intolerância ou preferência.';
    const parts = [
      draft.allergies.length
        ? `alergias: ${draft.allergies.join(', ')}`
        : draft.allergiesExplicit
          ? 'alergias: nenhuma'
          : '',
      draft.intolerances.length
        ? `intolerâncias: ${draft.intolerances.join(', ')}`
        : '',
      draft.avoidedFoods.length
        ? `prefere evitar: ${draft.avoidedFoods.join(', ')}`
        : '',
      draft.otherRestrictions.length
        ? `restrições alimentares: ${draft.otherRestrictions.join(', ')}`
        : '',
    ].filter(Boolean);
    if (draft.absenceCaveat && !draft.rawRestrictions.length)
      return 'Entendi: até onde você sabe, não há alergias nem restrições. Confirma assim? Responda “sim” para confirmar ou diga o que devo corrigir. Se descobrir alguma, me avise.';
    return `Confirma que ${parts.length ? parts.join('; ') : draft.specifiedCategories.includes('intolerances') ? 'não tem intolerâncias alimentares' : 'não tem alergias ou restrições alimentares'}? Responda “sim” para confirmar ou diga o que devo corrigir.`;
  }

  private recognize(field: Field, text: string): readonly string[] | undefined {
    const definition = this.registry.get(field);
    const answer = this.recognizer.recognize(
      {
        field,
        confirmationPolicy: definition.confirmationPolicy,
        reasonCode: 'MISSING_CONTEXTUAL_FIELD',
      },
      text,
    );
    return answer.disposition === 'RECOGNIZED' &&
      Array.isArray(answer.value) &&
      answer.value.every((value): value is string => typeof value === 'string')
      ? answer.value
      : undefined;
  }
  /** Short follow-up for an unsure answer; the original question stays open. */
  clarification(): string {
    return 'Sem problema. Me diga só o que você sabe: por exemplo “nenhuma”, “alergia a camarão” ou “intolerância a lactose”. Se lembrar de algo depois, é só me avisar.';
  }

  private join(items: readonly string[]): string {
    return items.length > 1
      ? `${items.slice(0, -1).join(', ')} e ${items[items.length - 1]}`
      : (items[0] ?? '');
  }
  private list(text: string): string[] {
    return text
      .split(/[,;]|\s+e\s+/iu)
      .map((value) => value.trim())
      .filter(Boolean);
  }
  private fold(text: string): string {
    return text
      .normalize('NFD')
      .replace(/\p{Diacritic}/gu, '')
      .toLowerCase()
      .trim();
  }
}
