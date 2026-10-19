import { WorkoutPlanV2Formatter } from './workout-plan-v2.formatter';
import { qualityPlan } from './workout-quality.fixtures';
import { loadArchivedHomeEvidence } from './workout-v15-archived-home.evidence';

// Opt-in only: the original response and FAILED job remain outside the repo.
const directory = process.env.SINGULFIT_WORKOUT_V15_EVIDENCE_DIR;
(directory ? describe : describe.skip)(
  'V15 original HOME provider response, read-only replay without provider',
  () => {
    it('recompiles original text, revalidates and projects phases in execution order', () => {
      if (!directory) throw new Error('EVIDENCE_DIRECTORY_REQUIRED');
      const { candidate, context, strategy, validation, job } =
        loadArchivedHomeEvidence(directory);
      expect(job.status).toBe('FAILED');
      expect(validation.status).not.toBe('INVALID');
      expect(candidate.sessions).toHaveLength(3);
      expect(candidate.sessions.map((s) => s.weekday)).toEqual([
        'MONDAY',
        'WEDNESDAY',
        'FRIDAY',
      ]);
      for (const session of candidate.sessions) {
        expect(session.blocks.map((b) => b.type)).toEqual([
          'WARM_UP',
          'STRENGTH',
          'COOLDOWN',
        ]);
        expect(session.estimatedDurationMinutes).toBeLessThanOrEqual(35);
      }
      const result = {
        ...qualityPlan(),
        ...candidate,
        referenceDate: context.referenceDate,
        strategy,
        validation,
      };
      const messages = new WorkoutPlanV2Formatter().format(result, {
        weekdays: candidate.sessions.map((s) => s.weekday ?? null),
      });
      // Summary + three days + closing invitation.
      expect(messages).toHaveLength(5);
      for (const msg of messages.slice(1, 4)) {
        const warmup = msg.indexOf('🔥 *Aquecimento*');
        const main = msg.indexOf('💪 *Força*');
        const cooldown = msg.indexOf('🧘 *Volta à calma*');
        expect(warmup).toBeGreaterThanOrEqual(0);
        expect(main).toBeGreaterThan(warmup);
        expect(cooldown).toBeGreaterThan(main);
        expect(msg).not.toContain('Não consegui apresentar');
      }
    });
  },
);
