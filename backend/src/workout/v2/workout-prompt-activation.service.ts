import {
  ConflictException,
  Injectable,
  NotFoundException,
  Optional,
  ServiceUnavailableException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { ConfigService } from '@nestjs/config';
import { PromptService } from '../../ai/prompt.service';
import { PrismaService } from '../../prisma/prisma.service';
import {
  WORKOUT_PLANNING_V2_PROMPT,
  WORKOUT_PLANNING_V2_PROMPT_V12,
} from './workout-planning-v2.prompt.definition';

/** Roll out the new immutable definition through the existing prompt lifecycle. */
@Injectable()
export class WorkoutPromptActivationService {
  constructor(
    private readonly prompts: PromptService,
    private readonly prisma: PrismaService,
    @Optional() private readonly config?: ConfigService,
  ) {}

  /** Fail closed: no rollout mode, missing config or missing user ID means V12.
   * GLOBAL needs both the mode and the explicit WORKOUT_V15_GLOBAL_AUTHORIZED=true
   * (same two-key pattern as the other global flags); any other value, including
   * "ALL", stays closed. */
  isV15Authorized(userId: string): boolean {
    const id = userId;
    if (!id.trim()) return false;
    const mode = this.config?.get<string>('WORKOUT_V15_ROLLOUT_MODE');
    if (mode === 'GLOBAL')
      return (
        this.config?.get<string>('WORKOUT_V15_GLOBAL_AUTHORIZED') === 'true'
      );
    if (mode !== 'ALLOWLIST') return false;
    const raw = this.config?.get<string>('WORKOUT_V15_ALLOWED_USER_IDS');
    return (
      typeof raw === 'string' &&
      raw.split(',').some((candidate) => candidate.trim() === id)
    );
  }

  /** Off unless WORKOUT_V15_FALLBACK_TO_V12 is exactly 'true'. */
  isV12FallbackEnabled(): boolean {
    return this.config?.get<string>('WORKOUT_V15_FALLBACK_TO_V12') === 'true';
  }

  /** Prompt names are versioned; each name has its own active revision. */
  async ensureActive(
    definition:
      | typeof WORKOUT_PLANNING_V2_PROMPT_V12
      | typeof WORKOUT_PLANNING_V2_PROMPT = WORKOUT_PLANNING_V2_PROMPT,
  ): Promise<void> {
    let active: Awaited<ReturnType<PromptService['getActive']>> | null = null;
    try {
      active = await this.prompts.getActive(definition.name);
    } catch (error: unknown) {
      if (!(error instanceof NotFoundException)) throw error;
    }
    if (active?.version === definition.version) {
      this.assertDefinition(active.prompt, definition);
      return;
    }
    if (active && active.version > definition.version)
      throw new ServiceUnavailableException(
        'Workout prompt version is newer than this engine',
      );
    let existing = await this.prisma.promptVersion.findUnique({
      where: {
        name_version: { name: definition.name, version: definition.version },
      },
    });
    if (!existing) {
      try {
        await this.prompts.createVersion({
          name: definition.name,
          version: definition.version,
          prompt: definition.instructions,
          capability: definition.capability,
          model: definition.model,
          jsonSchema: definition.schema as unknown as Prisma.InputJsonValue,
          isActive: true,
        });
        return;
      } catch (error: unknown) {
        // Concurrent first generation may already have created this immutable version.
        if (!(error instanceof ConflictException)) throw error;
        existing = await this.prisma.promptVersion.findUnique({
          where: {
            name_version: {
              name: definition.name,
              version: definition.version,
            },
          },
        });
        if (!existing) throw error;
      }
    }
    this.assertDefinition(existing.prompt, definition);
    await this.prompts.activate(existing.id);
  }
  private assertDefinition(
    prompt: string,
    definition:
      | typeof WORKOUT_PLANNING_V2_PROMPT_V12
      | typeof WORKOUT_PLANNING_V2_PROMPT,
  ): void {
    if (
      prompt.replace(/\r\n/gu, '\n') !==
      definition.instructions.replace(/\r\n/gu, '\n')
    )
      throw new ServiceUnavailableException(
        'Workout prompt definition mismatch',
      );
  }
}
