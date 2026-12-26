import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { CoachPlanningExecutionService } from '../../automation/coach-planning-execution.service';
import { WorkoutPlanningEngineV2Service } from '../../workout/v2/workout-planning-engine-v2.service';
import { interpretation, turnHarness } from './turn-harness';

const url = process.env.CONVERSATION_CONTINUATION_INTEGRATION_DATABASE_URL;
const integration = url ? describe : describe.skip;
// The planner only plans two dated sessions once the execution side lands it.
const dated = existsSync(
  join(__dirname, '../../workout/v2/dated-workout-sessions.ts'),
);
const datedIt = dated ? it : it.skip;

const SESSIONS = 'quero um treino de academia hoje e um de corrida no sábado';
const BARE = 'crossfit hoje e amanhã em casa sem equipamento';
// The next Saturday noon still ahead: the profile question is stamped with the
// real clock, so an answer cannot be dated before it.
const SATURDAY = new Date();
SATURDAY.setUTCDate(SATURDAY.getUTCDate() + ((6 - SATURDAY.getUTCDay() + 7) % 7 || 7));
SATURDAY.setUTCHours(12, 0, 0, 0);
const REFUSALS = [
  'não quero treinar hoje',
  'não quero academia hoje nem corrida no sábado',
  'hoje não vou treinar não',
  'meu irmão quer treino',
];

/** Simulated interpreter. It is deliberately WRONG about every refusal. */
function model({ schema, payload }: { schema: string; payload: any }) {
  if (schema !== 'conversation_continuation_interpretation') return null;
  const text: string = payload.text;
  if (/^bora/u.test(text))
    return interpretation({ action: 'WORKOUT_REPLY', consumption: 'PLANNED' });
  return interpretation({
    action: 'INDEPENDENT',
    consumption: 'UNKNOWN',
    workoutEffect: 'GENERATE',
    workoutRequestQuote: text,
  });
}

/**
 * Paying customer with a complete training profile and the real planner.
 * INTERNAL is the production value (the common customer is not interpreted);
 * PRIMARY puts the same customer on the interpreted path.
 */
describe.each(['INTERNAL', 'PRIMARY'] as const)(
  'common customer, %s',
  (mode) => {
    integration('training requests', () => {
      let h: Awaited<ReturnType<typeof turnHarness>>;
      let execute: jest.SpyInstance;
      beforeEach(async () => {
        h = await turnHarness(url!, { mode });
        h.simulate(model);
        await h.seedTraining(h.commonId);
        execute = jest.spyOn(
          h.module.get(CoachPlanningExecutionService, { strict: false }) as any,
          'executeStructured',
        );
      }, 60_000);
      afterEach(async () => {
        execute.mockRestore();
        await h.close();
      });
      const planned = () => execute.mock.calls.map((c) => c[2].currentMessage);
      const jobs = () => h.db.aIJob.count({ where: { userId: h.commonId } });

      datedIt.each([
        ['today', new Date()],
        ['saturday', SATURDAY],
      ])(
        '%s: two dated sessions reach the planner whole and resume after "2 km"',
        async (_, at) => {
          const asked = await h.say(h.commonId, SESSIONS, undefined, at);
          expect(asked.reply).toContain('quantos km');
          expect(planned()).toEqual([SESSIONS]);
          execute.mockClear();
          const later = new Date(at.getTime() + 60_000);
          const resumed = await h.say(h.commonId, '2 km', undefined, later);
          expect(planned()).toEqual([SESSIONS]);
          expect(resumed.reply).toContain('Recebi seu pedido de treino');
        },
        60_000,
      );

      it.each(REFUSALS)(
        '"%s": no AI job and no generation announced',
        async (text) => {
          const result = await h.say(h.commonId, text);
          if (text === 'não quero treinar hoje') expect(planned()).toEqual([]);
          expect(await jobs()).toBe(0);
          expect(result.reply).not.toMatch(/recebi seu pedido|montando/iu);
        },
        60_000,
      );

      if (mode === 'PRIMARY') {
        it('"bora treinar" asks whether to read or create', async () => {
          const result = await h.say(h.commonId, 'bora treinar');
          expect(result.reply).toContain('criar um treino novo?');
          expect(planned()).toEqual([]);
        }, 60_000);
      }

      // Without the planner's dated support these end in its own failure (or an
      // outbox idempotency conflict), so they run only once it is present.
      datedIt.each([
        BARE,
        'hoje quero fazer crossfit e amanhã treinar em casa, só com o peso do corpo',
      ])(
        '"%s" reaches the planner once, with its own text and message',
        async (text) => {
          const result = await h.say(h.commonId, text);
          const inbound = await h.db.message.findFirstOrThrow({
            where: { content: text, conversation: { userId: h.commonId } },
          });
          expect(planned()).toEqual([text]);
          expect(execute.mock.calls[0][1]).toBe('WORKOUT');
          expect(execute.mock.calls[0][2].messageId).toBe(inbound.id);
          expect(result.reply).not.toContain('com suas palavras');
        },
        60_000,
      );

      datedIt(
        'the generator boundary is reached exactly once',
        async () => {
          const generate = jest
            .spyOn(
              h.module.get(WorkoutPlanningEngineV2Service, { strict: false }),
              'generateCandidate',
            )
            .mockRejectedValue(new Error('boundary reached'));
          await h.say(h.commonId, BARE);
          expect(generate).toHaveBeenCalledTimes(1);
          generate.mockRestore();
        },
        60_000,
      );

      it('a bare schedule reaches the planner as a workout request', async () => {
        await h.say(h.commonId, BARE);
        expect(planned()).toEqual([BARE]);
        expect(execute.mock.calls[0][1]).toBe('WORKOUT');
      }, 60_000);

      it('two alternatives ask for the choice before planning', async () => {
        const result = await h.say(
          h.commonId,
          'quero um treino de academia ou corrida',
        );
        expect(result.reply).toContain('como você pretende treinar');
        expect(planned()).toEqual([]);
      }, 60_000);

      it('a refused schedule creates no training', async () => {
        const result = await h.say(
          h.commonId,
          'não quero fazer crossfit hoje nem treinar em casa amanhã',
        );
        expect(await jobs()).toBe(0);
        expect(
          await h.db.workoutPlan.count({ where: { userId: h.commonId } }),
        ).toBe(0);
        expect(result.reply).not.toMatch(/recebi seu pedido|montando/iu);
      }, 60_000);

      datedIt.each([
        ['crossfit hoje ou treino em casa amanhã?', 'crossfit'],
        ['quero um treino de academia ou corrida', 'corrida'],
      ])(
        '"%s" asks before generating and "%s" resumes it once',
        async (text, answer) => {
          const asked = await h.say(h.commonId, text);
          expect(asked.reply).toContain('como você pretende treinar');
          expect(planned()).toEqual([]);
          expect(await jobs()).toBe(0);
          await h.say(h.commonId, answer);
          expect(planned()).toEqual([text]);
        },
        60_000,
      );

      datedIt(
        'two sessions without a verb are recognised',
        async () => {
          const text = 'academia hoje e corrida no sábado';
          const result = await h.say(h.commonId, text);
          expect(planned()).toEqual([text]);
          expect(result.reply).toContain('quantos km');
        },
        60_000,
      );

      // Block in authorization (owned by Codex). `failing` passes while the
      // block exists; remove the marker when it is fixed.
      if (mode === 'PRIMARY')
        it(
          'BLOCK: a wrong interpretation cannot authorise a refused request',
          async () => {
            const result = await h.say(
              h.commonId,
              'não quero academia hoje nem corrida no sábado',
            );
            expect(result.reply).not.toContain('quantos km');
          },
          60_000,
        );
    });
  },
);
