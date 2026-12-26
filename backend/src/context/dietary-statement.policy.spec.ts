import { ActivationDietaryAnswersPolicy } from '../activation/activation-dietary-answers.policy';
import {
  consumedHistoryQuery,
  isDailyMealRequest,
  isPlannedDayRequest,
} from '../conversation/understanding/daily-query.policy';
import { namedFoods, restrictionStatement } from './dietary-statement.policy';

describe('one reading of restrictions, onboarding and conversation', () => {
  const onboarding = new ActivationDietaryAnswersPolicy();

  it.each([
    'tenho alergia a leite',
    'sou alérgico a leite',
    'eu tenho alergia ao leite',
    'Sou muito alérgica a leite.',
    'fico alérgico a leite',
  ])('"%s" is an allergy to milk in both', (text) => {
    expect(restrictionStatement(text)).toMatchObject({
      kind: 'ALLERGY',
      foods: ['leite'],
    });
    expect(onboarding.read(text)).toMatchObject({
      allergies: ['leite'],
      intolerances: [],
      status: 'CONFIRMATION_PENDING',
    });
  });

  it('leaves a mixed answer to the segment reader', () => {
    const text = 'tenho alergia a camarão e intolerância a lactose';
    expect(restrictionStatement(text)).toBeNull();
    expect(onboarding.read(text)).toMatchObject({
      allergies: ['camarão'],
      intolerances: ['LACTOSE'],
    });
  });

  it.each([
    'não, só não gosto de leite',
    'não é alergia, só não gosto de leite',
    'não, apenas não curto leite',
  ])('"%s" is a taste', (text) => {
    expect(onboarding.read(text)).toMatchObject({
      allergies: [],
      avoidedFoods: ['leite'],
      allergiesExplicit: true,
    });
  });

  it.each(['que eu saiba não', 'até onde sei, não', 'não que eu saiba'])(
    '"%s" keeps the caveat',
    (text) => {
      const draft = onboarding.read(text)!;
      expect(draft).toMatchObject({ allergies: [], absenceCaveat: true });
      expect(onboarding.prompt(draft)).toContain('até onde você sabe');
    },
  );

  it.each([
    'meu irmão tem alergia a leite',
    'tenho alergia a leite?',
    'acho que sou alérgico a leite',
    'não tenho alergia a leite',
    'troca o leite',
  ])('"%s" declares nothing', (text) => {
    expect(restrictionStatement(text)).toBeNull();
  });

  it('a bare yes is not a food name', () => {
    expect(namedFoods('sim')).toBeNull();
    expect(namedFoods('é leite')).toEqual(['leite']);
  });
});

describe('what was eaten is not what is planned', () => {
  it.each([
    'o que comi hoje?',
    'me lembra o que eu já almocei hoje',
    'quais refeições eu registrei ontem?',
    'mostra o que eu jantei',
  ])('"%s" reads the record', (text) => {
    expect(consumedHistoryQuery(text)).not.toBeNull();
    expect(isPlannedDayRequest(text)).toBe(false);
  });

  it.each([
    'o que devo comer hoje?',
    'o que eu vou comer hoje',
    'que que eu tenho que comer hoje?',
  ])('"%s" reads the plan', (text) => {
    expect(consumedHistoryQuery(text)).toBeNull();
    expect(isDailyMealRequest(text)).toBe(true);
  });

  it.each([
    'quantas calorias comi hoje?',
    'almocei arroz e feijão',
    'não lembro o que comi',
    'o que comer antes do treino?',
  ])('"%s" is neither', (text) => {
    expect(consumedHistoryQuery(text)).toBeNull();
    expect(isPlannedDayRequest(text)).toBe(false);
  });
});
