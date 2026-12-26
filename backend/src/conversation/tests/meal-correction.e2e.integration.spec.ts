import { interpretation, turnHarness } from './turn-harness';

const url = process.env.CONVERSATION_CONTINUATION_INTEGRATION_DATABASE_URL;
const integration = url ? describe : describe.skip;

/** What a competent interpreter returns for each sentence (simulated). */
function model({ schema, payload }: { schema: string; payload: any }) {
  if (schema !== 'conversation_continuation_interpretation') return null;
  const text: string = payload.text;
  const history: any[] = payload.intakeHistory ?? [];
  const latest = history[0]?.id ?? null;
  const intake = (extra: Record<string, unknown>) => ({
    kind: 'MEAL',
    day: 'TODAY',
    quote: text,
    action: 'ADD',
    targetRecordId: null,
    plannedMeal: false,
    date: null,
    changes: [],
    items: [],
    ...extra,
  });
  if (/^(almocei|jantei)/iu.test(text))
    return interpretation({
      meal: text.startsWith('almocei') ? 'LUNCH' : 'DINNER',
      description: text,
      intake: intake({
        items: /dois ovos/u.test(text)
          ? [{ foodQuote: 'ovos', quantityQuote: 'dois' }]
          : [],
      }),
    });
  const change =
    /foi só um ovo|era um ovo, não dois|na real comi um ovo só|na real foi um ovo só/iu.exec(
      text,
    );
  if (change)
    return interpretation({
      consumption: 'UNKNOWN',
      intake: intake({
        action: 'CORRECT',
        targetRecordId: latest,
        changes: [{ targetQuote: 'dois ovos', replacementQuote: 'um ovo' }],
        items: [{ foodQuote: 'ovo', quantityQuote: 'um' }],
      }),
    });
  return interpretation({ action: 'INDEPENDENT', consumption: 'UNKNOWN' });
}

integration('B2: meal correction through the production message path', () => {
  let h: Awaited<ReturnType<typeof turnHarness>>;
  beforeEach(async () => {
    h = await turnHarness(url!);
    h.simulate(model);
  }, 60_000);
  afterEach(async () => {
    await h.close();
  });

  const active = async (userId: string) =>
    (
      await h.db.nutritionIntakeRecord.findMany({
        where: { userId, kind: 'MEAL', voidedAt: null },
        orderBy: { reportedAt: 'asc' },
      })
    ).map((row: any) => row.evidence.description ?? row.evidence.quote);

  const log = (label: string, turn: { reply: string; modelCalls: string[] }) =>
    process.stdout.write(
      `${label} => ${turn.reply} [model: ${turn.modelCalls.length}]\n`,
    );

  it.each(['foi só um ovo', 'era um ovo, não dois', 'na real comi um ovo só'])(
    'changes only the egg quantity: %s',
    async (correction) => {
      const u = h.internalId;
      log('meal', await h.say(u, 'almocei arroz, feijão e dois ovos'));
      const turn = await h.say(u, correction);
      log(correction, turn);
      expect(await active(u)).toEqual(['almocei arroz, feijão e um ovo']);
      expect(turn.reply).toContain('arroz, feijão e um ovo');
      await h.say(u, correction, turn.messageId);
      expect(await active(u)).toEqual(['almocei arroz, feijão e um ovo']);
      const history = await h.say(u, 'o que comi hoje?');
      log('history', history);
      expect(history.reply).toContain('arroz, feijão e um ovo');
      expect(history.reply).not.toContain('dois ovos');
    },
    60_000,
  );

  it('asks which meal before writing when two could be meant', async () => {
    const u = h.internalId;
    await h.say(u, 'almocei arroz, feijão e dois ovos');
    await h.say(u, 'jantei pão e dois ovos');
    const ask = await h.say(u, 'foi só um ovo');
    log('ambiguous', ask);
    expect(ask.reply).toMatch(/Qual refeição/u);
    expect(await active(u)).toEqual([
      'almocei arroz, feijão e dois ovos',
      'jantei pão e dois ovos',
    ]);
    const chosen = await h.say(u, 'o do almoço');
    log('choice', chosen);
    expect((await active(u)).sort()).toEqual([
      'almocei arroz, feijão e um ovo',
      'jantei pão e dois ovos',
    ]);
  }, 60_000);

  it('common user: shows the path taken outside the internal list', async () => {
    const u = h.commonId;
    for (const text of [
      'almocei arroz, feijão e dois ovos',
      'foi só um ovo',
      'o que comi hoje?',
    ])
      log(`common: ${text}`, await h.say(u, text));
    expect(await active(u)).toEqual([]);
  }, 60_000);
});

integration('B2: common customer', () => {
  const run = async (mode: 'INTERNAL' | 'PRIMARY') => {
    const h = await turnHarness(url!, { mode });
    h.simulate(model);
    return h;
  };
  const active = async (h: Awaited<ReturnType<typeof run>>) =>
    (
      await h.db.nutritionIntakeRecord.findMany({
        where: { userId: h.commonId, kind: 'MEAL', voidedAt: null },
        orderBy: { reportedAt: 'asc' },
      })
    ).map((row: any) => row.evidence.description ?? row.evidence.quote);

  it('interpreted path: one active meal with one egg, also on redelivery', async () => {
    const h = await run('PRIMARY');
    try {
      await h.say(h.commonId, 'almocei arroz, feijão e dois ovos');
      const fix = await h.say(h.commonId, 'na real foi um ovo só');
      await h.say(h.commonId, 'na real foi um ovo só', fix.messageId);
      expect(await active(h)).toEqual(['almocei arroz, feijão e um ovo']);
      const history = await h.say(h.commonId, 'o que comi hoje?');
      expect(history.reply).toContain('arroz, feijão e um ovo');
      expect(history.reply).not.toContain('dois ovos');
    } finally {
      await h.close();
    }
  }, 60_000);

  it('interpreted path: asks which meal before changing history', async () => {
    const h = await run('PRIMARY');
    try {
      await h.say(h.commonId, 'almocei arroz, feijão e dois ovos');
      await h.say(h.commonId, 'jantei pão e dois ovos');
      const ask = await h.say(h.commonId, 'na real foi um ovo só');
      expect(ask.reply).toContain('Qual refeição');
      expect(await active(h)).toEqual([
        'almocei arroz, feijão e dois ovos',
        'jantei pão e dois ovos',
      ]);
    } finally {
      await h.close();
    }
  }, 60_000);

  it('production configuration: the meal is NOT recorded', async () => {
    const h = await run('INTERNAL');
    try {
      const turn = await h.say(h.commonId, 'almocei arroz, feijão e dois ovos');
      expect(turn.modelCalls).toEqual([]);
      expect(await active(h)).toEqual([]);
    } finally {
      await h.close();
    }
  }, 60_000);
});
