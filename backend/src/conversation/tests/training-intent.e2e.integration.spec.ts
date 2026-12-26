import { CoachPlanningExecutionService } from '../../automation/coach-planning-execution.service';
import { interpretation, turnHarness } from './turn-harness';

const url = process.env.CONVERSATION_CONTINUATION_INTEGRATION_DATABASE_URL;
const integration = url ? describe : describe.skip;

/** Simulated interpreter, including the wrong claims seen as risks. */
function model({ schema, payload }: { schema: string; payload: any }) {
  if (schema !== 'conversation_continuation_interpretation') return null;
  const text: string = payload.text;
  if (/s[áa]bado/iu.test(text))
    return interpretation({
      action: 'INDEPENDENT',
      consumption: 'UNKNOWN',
      workoutEffect: 'GENERATE',
      workoutRequestQuote: text,
    });
  if (payload.pending?.kind === 'WORKOUT_CHOICE')
    return /hoje/iu.test(text)
      ? interpretation({
          action: 'WORKOUT_QUERY',
          reference: 'PENDING',
          consumption: 'UNKNOWN',
        })
      : interpretation({
          action: 'WORKOUT_REPLY',
          consumption: 'UNKNOWN',
          reference: 'PENDING',
          workoutEffect: 'GENERATE',
          workoutRequestQuote: text,
        });
  const wrongClaim = /irm[aã]o|n[aã]o quero|n[aã]o vou/iu.test(text);
  if (wrongClaim)
    return interpretation({
      action: 'WORKOUT_REPLY',
      consumption: 'UNKNOWN',
      workoutEffect: 'GENERATE',
      workoutRequestQuote: text,
      response: 'Vamos montar seu treino!',
    });
  if (/bora|voltar a treinar|voltar pra ativa/iu.test(text))
    return interpretation({
      action: 'WORKOUT_REPLY',
      consumption: 'PLANNED',
      response: 'Vamos montar seu treino!',
    });
  return interpretation({ action: 'INDEPENDENT', consumption: 'UNKNOWN' });
}

integration('B1: interpretation reaches the action', () => {
  let h: Awaited<ReturnType<typeof turnHarness>>;
  beforeEach(async () => {
    h = await turnHarness(url!);
    h.simulate(model);
  }, 60_000);
  afterEach(async () => {
    await h.close();
  });
  const jobs = (userId: string) => h.db.aIJob.count({ where: { userId } });

  it.each([
    'bora treinar',
    'tô querendo voltar a treinar',
    // not used to write the rule
    'quero voltar pra ativa',
  ])('internal: "%s" asks which, without claiming a plan', async (text) => {
    const result = await h.say(h.internalId, text);
    expect(result.reply).toBe(
      'Você quer ver o seu treino de hoje ou criar um treino novo?',
    );
    expect(await jobs(h.internalId)).toBe(0);
  });

  // Zero AI jobs here does not prove the backend veto: these synthetic users
  // have no training profile. With a model that wrongly answers GENERATE, the
  // authorization policy (execution side) still accepts some of these phrases.
  it.each([
    'não quero treinar hoje',
    'meu irmão quer treino',
    // not used to write the rule
    'hoje não vou treinar não',
    'monta um treino pro meu irmão',
  ])(
    'neither user starts a plan for "%s"',
    async (text) => {
      for (const id of [h.internalId, h.commonId]) {
        const result = await h.say(id, text);
        expect(result.reply).not.toMatch(
          /vamos montar|come[cç]ando a montar/iu,
        );
        expect(await jobs(id)).toBe(0);
      }
    },
    60_000,
  );

  it.each([
    'academia hoje e corrida no sábado',
    'musculação hoje, corrida no sábado',
    // not used to write the rule
    'hoje musculação e sábado correr',
  ])(
    'internal: "%s" reaches the planner whole, with no choice question',
    async (text) => {
      const planner: any = h.module.get(CoachPlanningExecutionService, {
        strict: false,
      });
      const execute = jest.spyOn(planner, 'executeStructured');
      const result = await h.say(h.internalId, text);
      expect(result.reply).not.toContain('por qual começo');
      expect(execute).toHaveBeenCalledWith(
        h.internalId,
        'WORKOUT',
        expect.objectContaining({ currentMessage: text }),
      );
    },
    60_000,
  );

  it.each([
    'quero correr na rua, mas meu joelho dói',
    // not used to write the rule
    'me monta um treino de corrida, meu joelho tá doendo',
  ])(
    'both users: pain reaches the safety decision: "%s"',
    async (text) => {
      for (const id of [h.internalId, h.commonId]) {
        const result = await h.say(id, text);
        expect(result.reply).toContain('desconforto');
        expect(await jobs(id)).toBe(0);
      }
    },
    60_000,
  );

  it.each([
    ['bora treinar', 'quero criar um novo'],
  ])(
    'after "%s", "%s" reaches the planner',
    async (first, answer) => {
      const planner: any = h.module.get(CoachPlanningExecutionService, {
        strict: false,
      });
      const execute = jest.spyOn(planner, 'executeStructured');
      await h.say(h.internalId, first);
      expect(execute).not.toHaveBeenCalled();
      await h.say(h.internalId, answer);
      // What the planner (owned by the execution side) received for this turn.
      expect(execute).toHaveBeenCalledWith(
        h.internalId,
        'WORKOUT',
        expect.objectContaining({
          currentMessage: answer,
          workoutEffectAuthorization: {
            effect: 'GENERATE',
            requestQuote: answer,
            interpreted: true,
          },
        }),
      );
    },
    60_000,
  );

  it('after the choice question, "o de hoje" reads and creates nothing', async () => {
    await h.say(h.internalId, 'bora treinar');
    const result = await h.say(h.internalId, 'o de hoje');
    expect(result.reply).toMatch(/plano|treino/iu);
    expect(await jobs(h.internalId)).toBe(0);
  });
});
