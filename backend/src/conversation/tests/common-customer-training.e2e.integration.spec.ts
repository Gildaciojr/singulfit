import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { CoachPlanningExecutionService } from '../../automation/coach-planning-execution.service';
import { interpretation, turnHarness } from './turn-harness';

const url = process.env.CONVERSATION_CONTINUATION_INTEGRATION_DATABASE_URL;
const integration = url ? describe : describe.skip;
// The planner only plans two dated sessions once the execution side lands it.
const dated = existsSync(
  join(__dirname, '../../workout/v2/dated-workout-sessions.ts'),
);
const datedIt = dated ? it : it.skip;

const SESSIONS = 'quero um treino de academia hoje e um de corrida no sábado';
const SATURDAY = new Date('2026-12-26T12:00:00Z');
const REFUSALS = [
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
          expect(await jobs()).toBe(0);
          expect(result.reply).not.toMatch(/recebi seu pedido|montando/iu);
        },
        60_000,
      );

      if (mode === 'PRIMARY') {
        datedIt(
          'two sessions without a verb reach the planner whole',
          async () => {
            const text = 'academia hoje e corrida no sábado';
            const result = await h.say(h.commonId, text);
            expect(planned()).toEqual([text]);
            expect(result.reply).toContain('quantos km');
          },
          60_000,
        );
        it('"bora treinar" asks whether to read or create', async () => {
          const result = await h.say(h.commonId, 'bora treinar');
          expect(result.reply).toContain('criar um treino novo?');
          expect(planned()).toEqual([]);
        }, 60_000);
      }

      // Blocks that stop in planning/authorization (owned by Codex). `failing`
      // passes while the block exists; remove the marker when it is fixed.
      it.failing(
        'BLOCK: "academia ou corrida" asks for the choice',
        async () => {
          const result = await h.say(
            h.commonId,
            'quero um treino de academia ou corrida',
          );
          expect(result.reply).toMatch(/modalidade|academia ou corrida/iu);
          expect(result.reply).not.toContain('quantos km');
        },
        60_000,
      );
      if (mode === 'INTERNAL')
        it.failing(
          'BLOCK: two sessions without a verb are recognised',
          async () => {
            const result = await h.say(
              h.commonId,
              'academia hoje e corrida no sábado',
            );
            expect(result.reply).toContain('quantos km');
          },
          60_000,
        );
      else
        it.failing(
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
