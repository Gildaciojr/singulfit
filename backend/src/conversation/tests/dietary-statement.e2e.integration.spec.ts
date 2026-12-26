import { CoachProfileSnapshotBuilder } from '../../context/coach-profile-snapshot.builder';
import { interpretation, turnHarness } from './turn-harness';

const url = process.env.CONVERSATION_CONTINUATION_INTEGRATION_DATABASE_URL;
const integration = url ? describe : describe.skip;

integration('B2: restrictions through the production message path', () => {
  let h: Awaited<ReturnType<typeof turnHarness>>;
  beforeEach(async () => {
    h = await turnHarness(url!);
    h.simulate(({ schema }) =>
      schema === 'conversation_continuation_interpretation'
        ? interpretation({ action: 'INDEPENDENT', consumption: 'UNKNOWN' })
        : null,
    );
  }, 60_000);
  afterEach(async () => {
    await h.close();
  });

  const active = async (
    userId: string,
    field: 'ALLERGIES' | 'FOOD_INTOLERANCES' | 'DECLARED_FOOD_REJECTIONS',
  ) =>
    (
      await h.db.coachProfileFieldValue.findMany({
        where: { userId, field, isActive: true },
      })
    ).map((row) => [row.status, row.textListValue]);
  const planned = async (userId: string) => {
    const snapshot = await h.module
      .get(CoachProfileSnapshotBuilder, { strict: false })
      .build(userId, new Date());
    return snapshot.restrictions.allergies;
  };
  const users = () =>
    [
      ['internal', h.internalId],
      ['common', h.commonId],
    ] as const;

  it.each([
    'tenho alergia a leite',
    'sou alérgico a leite',
    'eu tenho alergia ao leite',
    // not used to write the policy
    'olha, sou muito alérgica a leite',
  ])(
    '"%s" asks, saves on "sim" and reaches the next plan',
    async (text) => {
      for (const [, id] of users()) {
        const asked = await h.say(id, text);
        expect(asked.reply).toContain('Confirma que você tem alergia a leite?');
        expect(await active(id, 'ALLERGIES')).toEqual([]);
        const saved = await h.say(id, 'sim');
        expect(saved.reply).toContain('Registrei sua alergia a leite');
        await h.say(id, 'sim', saved.messageId);
        expect(await active(id, 'ALLERGIES')).toEqual([
          ['CONFIRMED', ['leite']],
        ]);
        expect(JSON.stringify(await planned(id))).toContain('"KNOWN"');
        expect(JSON.stringify(await planned(id))).toContain('leite');
      }
    },
    60_000,
  );

  it('keeps earlier restrictions when another is confirmed', async () => {
    for (const [, id] of users()) {
      await h.say(id, 'tenho alergia a camarão');
      await h.say(id, 'isso mesmo');
      await h.say(id, 'troca o leite porque tenho alergia');
      const saved = await h.say(id, 'sim');
      expect(saved.reply).toContain('não foi alterado automaticamente');
      expect(await active(id, 'ALLERGIES')).toEqual([
        ['CONFIRMED', ['camarão', 'leite']],
      ]);
    }
  }, 60_000);

  it('asks which food, and records an intolerance as such', async () => {
    for (const [, id] of users()) {
      expect((await h.say(id, 'tenho alergia')).reply).toContain(
        'A qual alimento',
      );
      expect((await h.say(id, 'ovo')).reply).toContain('alergia a ovo?');
      expect((await h.say(id, 'não')).reply).toContain('não registrei');
      expect(await active(id, 'ALLERGIES')).toEqual([]);
      await h.say(id, 'sou intolerante à lactose');
      expect((await h.say(id, 'sim')).reply).toContain('intolerância');
      expect(await active(id, 'FOOD_INTOLERANCES')).toEqual([
        ['CONFIRMED', ['LACTOSE']],
      ]);
      expect(await active(id, 'ALLERGIES')).toEqual([]);
    }
  }, 60_000);

  it.each([
    'não, só não gosto de leite',
    // not used to write the policy
    'não, apenas não curto leite',
  ])(
    '"%s" records a taste, not an allergy',
    async (text) => {
      for (const [, id] of users()) {
        await h.say(id, 'tenho alergia a leite');
        const answer = await h.say(id, text);
        expect(answer.reply).toContain('não registrei como alergia');
        expect(await active(id, 'ALLERGIES')).toEqual([]);
        expect(await active(id, 'DECLARED_FOOD_REJECTIONS')).toEqual([
          ['CONFIRMED', ['leite']],
        ]);
      }
    },
    60_000,
  );

  it.each(['que eu saiba não', 'até onde eu sei, não'])(
    '"%s" records nothing and keeps the doubt',
    async (text) => {
      for (const [, id] of users()) {
        await h.say(id, 'sou alérgico a leite');
        const answer = await h.say(id, text);
        expect(answer.reply).toContain('não marquei como ausência confirmada');
        expect(await active(id, 'ALLERGIES')).toEqual([]);
      }
    },
    60_000,
  );
});
