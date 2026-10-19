import { ConfigService } from '@nestjs/config';
import { mkdtemp, readFile, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { OpenAIGateway } from './openai.gateway';
import {
  OpenAILocalCanaryGuard,
  WORKOUT_CANARY_LIMITS,
} from './openai-local-canary.guard';
import { WORKOUT_PLANNING_V2_PROMPT_V15 } from '../workout/v2/workout-planning-v2.prompt.definition';
import { AIUsageService } from './ai-usage.service';
import type { PrismaService } from '../prisma/prisma.service';
import { AIJobType } from '@prisma/client';

describe('Full-model Workout canary: immutable historical ledger and total budget', () => {
  let directory: string;
  let values: Record<string, string>;
  let config: ConfigService;
  const historical = Array.from({ length: 14 }, (_, i) => ({
    key: String(i + 1).padStart(64, '0'),
    operation: String(i === 13 ? 13 : i + 1).padStart(64, '0'),
    attempt: i === 13 ? 2 : 1,
    reservedMicroUsd: 78000,
    responseId: `resp_history_${i}`,
    terminal: true,
    terminalDigest: 'synthetic-terminal',
    actualMicroUsd: 0,
    inputTokens: 0,
    outputTokens: 0,
    reasoningTokens: 0,
    cachedInputTokens: 0,
  }));
  beforeEach(async () => {
    directory = await mkdtemp(
      join(tmpdir(), 'singulfit-openai-canary-full-test-'),
    );
    values = {
      NODE_ENV: 'test',
      OPENAI_LOCAL_CANARY_MODE: 'ENFORCED',
      OPENAI_LOCAL_CANARY_AUTHORIZED: 'YES',
      OPENAI_LOCAL_CANARY_WORKOUT_AUTHORIZED: 'YES',
      OPENAI_LOCAL_CANARY_BUDGET_USD: '3.50',
      OPENAI_LOCAL_CANARY_LEDGER: join(directory, 'ledger.json'),
      OPENAI_API_KEY: 'synthetic',
      OPENAI_MODEL_TEXT: 'gpt-5.4-mini',
      OPENAI_WORKOUT_MODEL: 'gpt-5.4',
      OPENAI_TEXT_INPUT_COST_PER_1M_USD: '0.75',
      OPENAI_TEXT_OUTPUT_COST_PER_1M_USD: '4.50',
      OPENAI_WORKOUT_INPUT_COST_PER_1M_USD: '2.50',
      OPENAI_WORKOUT_OUTPUT_COST_PER_1M_USD: '15.00',
    };
    config = new ConfigService(values);
    await writeFile(
      values.OPENAI_LOCAL_CANARY_LEDGER,
      JSON.stringify({
        version: 1,
        model: 'gpt-5.4-mini',
        halted: false,
        reservations: historical,
      }),
    );
  });
  afterEach(async () => {
    jest.restoreAllMocks();
    await rm(directory, { recursive: true });
  });
  const result = (id: string) => ({
    responseId: id,
    model: WORKOUT_CANARY_LIMITS.snapshot,
    outputText: '{}',
    promptTokens: 32000,
    completionTokens: 12000,
    totalTokens: 44000,
    cachedInputTokens: 1000,
    reasoningTokens: 1000,
  });
  async function finish(
    guard: OpenAILocalCanaryGuard,
    operation: string,
    attempt = 1,
  ) {
    const key = await guard.reserve(
      `${operation}:attempt:${attempt}`,
      'gpt-5.4',
    );
    const id = `resp_${operation}_${attempt}`;
    await guard.acknowledge(key, id);
    await guard.finish(id, result(id));
  }
  it('allows six new operations, one repair each, but stops at the cumulative USD 3.50 reservation ceiling', async () => {
    const guard = new OpenAILocalCanaryGuard(config);
    for (let i = 0; i < 6; i++) await finish(guard, `new_${i}`);
    for (let i = 0; i < 3; i++) await finish(guard, `new_${i}`, 2);
    await expect(finish(guard, 'new_3', 2)).rejects.toThrow('ceiling');
    await expect(finish(guard, 'seventh')).rejects.toThrow('ceiling');
    const ledger = JSON.parse(
      await readFile(values.OPENAI_LOCAL_CANARY_LEDGER, 'utf8'),
    ) as {
      reservations: Array<{
        reservedMicroUsd: number;
        actualMicroUsd: number;
        model?: string;
      }>;
    };
    expect(ledger.reservations.slice(0, 14)).toEqual(historical);
    expect(
      ledger.reservations.reduce((n, r) => n + r.reservedMicroUsd, 0),
    ).toBe(3432000);
    expect(ledger.reservations[14].actualMicroUsd).toBe(257750);
    expect(ledger.reservations[14].model).toBe('gpt-5.4');
    await expect(finish(guard, 'new_0', 2)).rejects.toThrow('already reserved');
  });
  it('never recreates a missing ledger or reuses a pending reservation', async () => {
    const guard = new OpenAILocalCanaryGuard(config);
    await guard.reserve('pending:attempt:1', 'gpt-5.4');
    await expect(guard.reserve('another:attempt:1', 'gpt-5.4')).rejects.toThrow(
      'concurrency',
    );
    values.OPENAI_LOCAL_CANARY_LEDGER = join(
      directory,
      'missing',
      'ledger.json',
    );
    await expect(guard.reserve('missing:attempt:1', 'gpt-5.4')).rejects.toThrow(
      'own local temporary directory',
    );
  });
  it('keeps an over-limit provider response blocked on every subsequent retrieval and never releases its reservation', async () => {
    const guard = new OpenAILocalCanaryGuard(config);
    const key = await guard.reserve('overrun:attempt:1', 'gpt-5.4');
    await guard.acknowledge(key, 'resp_overrun');
    const observed = {
      ...result('resp_overrun'),
      promptTokens: 7280,
      completionTokens: 16255,
      totalTokens: 23535,
      reasoningTokens: 16255,
      cachedInputTokens: 0,
    };
    await expect(guard.finish('resp_overrun', observed)).rejects.toThrow(
      'mismatch',
    );
    const before = await readFile(values.OPENAI_LOCAL_CANARY_LEDGER, 'utf8');
    expect(JSON.parse(before)).toMatchObject({ halted: true });
    expect(
      (
        JSON.parse(before) as {
          reservations: Array<{
            reservedMicroUsd: number;
            actualMicroUsd: number;
            terminal: boolean;
          }>;
        }
      ).reservations.at(-1),
    ).toMatchObject({
      reservedMicroUsd: 260000,
      actualMicroUsd: 262025,
      terminal: true,
    });
    await expect(guard.finish('resp_overrun', observed)).rejects.toThrow(
      'halted',
    );
    await expect(guard.assertOwned('resp_overrun')).rejects.toThrow('halted');
    await expect(guard.reserve('next:attempt:1', 'gpt-5.4')).rejects.toThrow(
      'halted',
    );
    expect(await readFile(values.OPENAI_LOCAL_CANARY_LEDGER, 'utf8')).toBe(
      before,
    );
  });
  it('requires separate explicit authorization and actual full-model tariffs', () => {
    values.OPENAI_WORKOUT_INPUT_COST_PER_1M_USD = '0.75';
    expect(() =>
      new OpenAILocalCanaryGuard(new ConfigService(values)).assertConfiguration(
        'gpt-5.4',
      ),
    ).toThrow('pricing');
    values.OPENAI_WORKOUT_INPUT_COST_PER_1M_USD = '2.50';
    delete values.OPENAI_LOCAL_CANARY_WORKOUT_AUTHORIZED;
    expect(() =>
      new OpenAILocalCanaryGuard(new ConfigService(values)).assertConfiguration(
        'gpt-5.4',
      ),
    ).toThrow('pricing');
  });
  it('isolates Workout model selection and charges its own rates without changing global text', async () => {
    const gateway = new OpenAIGateway(config);
    expect(gateway.getRequestedTextModel()).toBe('gpt-5.4-mini');
    expect(gateway.getRequestedTextModel('workout_plan_draft_v14')).toBe(
      'gpt-5.4-mini',
    );
    expect(gateway.getRequestedTextModel('workout_weekly_program_v15')).toBe(
      'gpt-5.4',
    );
    const bodies: Record<string, unknown>[] = [];
    jest.spyOn(global, 'fetch').mockImplementation((url, init) => {
      if (
        (typeof url === 'string'
          ? url
          : url instanceof URL
            ? url.href
            : url.url
        ).endsWith('/input_tokens')
      )
        return Promise.resolve(
          new Response(
            JSON.stringify({
              object: 'response.input_tokens',
              input_tokens: 7000,
            }),
          ),
        );
      if (init?.method === 'POST') {
        if (typeof init.body !== 'string') throw new Error('Missing body');
        bodies.push(JSON.parse(init.body) as Record<string, unknown>);
        return Promise.resolve(
          new Response(JSON.stringify({ id: 'resp_full' })),
        );
      }
      return Promise.resolve(
        new Response(
          JSON.stringify({
            id: 'resp_full',
            status: 'completed',
            model: WORKOUT_CANARY_LIMITS.snapshot,
            output_text: '{}',
            usage: {
              input_tokens: 7000,
              output_tokens: 5000,
              total_tokens: 12000,
            },
          }),
        ),
      );
    });
    await gateway.startBackgroundTextResponse({
      instructions: 'synthetic',
      input: '{}',
      requestId: 'full:attempt:1',
      jsonSchema: WORKOUT_PLANNING_V2_PROMPT_V15.schema,
    });
    await gateway.retrieveTextResponse('resp_full');
    expect(bodies[0]).toMatchObject({
      model: 'gpt-5.4',
      reasoning: { effort: 'medium' },
      max_output_tokens: 12000,
      service_tier: 'default',
      truncation: 'disabled',
    });
    const usage = new AIUsageService({} as PrismaService, config);
    expect(
      usage
        .estimateCost(
          AIJobType.TEXT,
          32000,
          12000,
          WORKOUT_CANARY_LIMITS.snapshot,
        )
        .toString(),
    ).toBe('0.26');
    expect(
      usage
        .estimateCost(AIJobType.TEXT, 32000, 12000, 'gpt-5.4-mini')
        .toString(),
    ).toBe('0.078');
  });
  it.each(['HTTP', 'TIMEOUT', 'INVALID', 'EXCESSIVE'])(
    'does not reserve or create when full-model token confirmation fails: %s',
    async (failure) => {
      const before = await readFile(values.OPENAI_LOCAL_CANARY_LEDGER, 'utf8');
      const network = jest.spyOn(global, 'fetch').mockImplementation(() =>
        failure === 'TIMEOUT'
          ? Promise.reject(new DOMException('timeout', 'TimeoutError'))
          : Promise.resolve(
              new Response(
                JSON.stringify(
                  failure === 'INVALID'
                    ? {}
                    : {
                        object: 'response.input_tokens',
                        input_tokens: failure === 'EXCESSIVE' ? 32001 : 7000,
                      },
                ),
                { status: failure === 'HTTP' ? 503 : 200 },
              ),
            ),
      );
      await expect(
        new OpenAIGateway(config).startBackgroundTextResponse({
          instructions: 'synthetic',
          input: '{}',
          requestId: 'new:attempt:1',
          jsonSchema: WORKOUT_PLANNING_V2_PROMPT_V15.schema,
        }),
      ).rejects.toThrow();
      expect(network).toHaveBeenCalledTimes(1);
      expect(await readFile(values.OPENAI_LOCAL_CANARY_LEDGER, 'utf8')).toBe(
        before,
      );
    },
  );
});
