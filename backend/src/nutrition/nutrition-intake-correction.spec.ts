import { intakeEvidence } from './nutrition-intake-evidence.policy';
import { recordedPortion } from './nutrition-recorded-portion.policy';

// B3 (23/10): a correction revises the referenced record (never a second
// intake); a refusal never revises; unknown quantities stay unknown.
const correct = (text: string, quote = text) =>
  intakeEvidence(
    {
      kind: 'MEAL',
      action: 'CORRECT',
      targetRecordId: 'previous-record',
      day: 'TODAY',
      meal: 'LUNCH',
      quote,
    },
    text,
  );

describe('meal correction (B3)', () => {
  it.each([
    'não foi arroz, foi batata',
    'errei, foi peixe e não frango',
    'me enganei: comi 2 ovos',
    'na verdade foi macarrão',
    'não foi arroz, corrige pra batata',
    'era tapioca e não pão',
    'ou melhor, foi uma salada',
    'corrige o almoço: frango com batata',
  ])('"%s" revises the referenced record', (text) => {
    expect(correct(text)).toMatchObject({
      action: 'CORRECT',
      targetRecordId: 'previous-record',
    });
  });

  it.each([
    'não corrige nada',
    'não precisa corrigir',
    'comi batata no almoço',
    'gostei do almoço',
  ])('"%s" is not a correction', (text) => {
    expect(correct(text)).toBeNull();
  });

  it.each(['não apaga meu almoço', 'não precisa apagar o registro'])(
    '"%s" never deletes',
    (text) => {
      expect(
        intakeEvidence(
          {
            kind: 'VOID',
            action: 'DELETE',
            targetRecordId: 'previous-record',
            day: 'TODAY',
            quote: text,
          },
          text,
        ),
      ).toBeNull();
    },
  );

  it('a correction without a referenced record is refused', () => {
    expect(
      intakeEvidence(
        { kind: 'MEAL', action: 'CORRECT', day: 'TODAY', quote: 'foi batata' },
        'errei, foi batata',
      ),
    ).toBeNull();
  });
});

describe('unknown quantities stay unknown (B3)', () => {
  it('an item whose quantity the customer did not say is dropped, not guessed', () => {
    const text = 'comi arroz e frango no almoço';
    expect(
      intakeEvidence(
        {
          kind: 'MEAL',
          day: 'TODAY',
          meal: 'LUNCH',
          quote: text,
          items: [
            { foodQuote: 'arroz', quantityQuote: '100 g' },
            { foodQuote: 'frango', quantityQuote: '1 filé' },
          ],
        },
        text,
      ),
    ).toMatchObject({ items: [] });
  });

  const plan = [
    {
      foodName: 'Arroz',
      quantity: '100 g',
      calories: 130,
      protein: 2.5,
      carbs: 28,
      fat: 0.3,
    },
  ];
  it.each([
    ['um prato', 'a word quantity'],
    ['2 colheres', 'a different unit'],
    ['bastante', 'no quantity'],
  ])('"%s" (%s) never scales the plan portion', (quantityQuote) => {
    expect(recordedPortion(plan, { foodQuote: 'arroz', quantityQuote })).toBeNull();
  });
  it('the same unit scales literally', () => {
    expect(
      recordedPortion(plan, { foodQuote: 'arroz', quantityQuote: '150 g' }),
    ).toMatchObject({ calories: 195 });
  });
  it('a food absent from the plan has no estimate', () => {
    expect(
      recordedPortion(plan, { foodQuote: 'feijão', quantityQuote: '100 g' }),
    ).toBeNull();
  });
});
