import { ConfigService } from '@nestjs/config';
import { readFileSync } from 'node:fs';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { join, resolve, sep } from 'node:path';
import { tmpdir } from 'node:os';
import { OpenAIGateway } from './openai.gateway';
import {
  LOCAL_CANARY_LIMITS,
  OpenAILocalCanaryGuard,
} from './openai-local-canary.guard';
import { WORKOUT_PLANNING_V2_PROMPT_V14 as WORKOUT_PLANNING_V2_PROMPT } from '../workout/v2/workout-planning-v2.prompt.definition';
import {
  WORKOUT_PLANNING_V2_PROMPT_V12,
  WORKOUT_PLANNING_V2_PROMPT_V13,
  WORKOUT_PLANNING_V2_PROMPT_V14,
  WORKOUT_PLANNING_V2_PROMPT_V15,
} from '../workout/v2/workout-planning-v2.prompt.definition';
import { AIUsageService } from './ai-usage.service';
import { AIJobType } from '@prisma/client';
import type { PrismaService } from '../prisma/prisma.service';

describe('Local Workout V12 canary financial isolation (no network)', () => {
  let directory: string;
  let values: Record<string, string>;
  let config: ConfigService;
  let sequence: number;
  let creates: Array<Record<string, unknown>>;

  beforeEach(async () => {
    directory = await mkdtemp(join(tmpdir(), 'singulfit-openai-canary-test-'));
    values = {
      NODE_ENV: 'test',
      OPENAI_LOCAL_CANARY_MODE: 'ENFORCED',
      OPENAI_LOCAL_CANARY_AUTHORIZED: 'YES',
      OPENAI_LOCAL_CANARY_LEDGER: join(directory, 'ledger.json'),
      OPENAI_API_KEY: 'synthetic-never-a-real-key',
      OPENAI_MODEL_TEXT: 'gpt-5.4-mini',
      OPENAI_TEXT_INPUT_COST_PER_1M_USD: '0.75',
      OPENAI_TEXT_OUTPUT_COST_PER_1M_USD: '4.50',
    };
    config = { get: (key: string) => values[key] } as unknown as ConfigService;
    sequence = 0;
    creates = [];
    jest.spyOn(global, 'fetch').mockImplementation((url, init) => {
      if (urlText(url).endsWith('/input_tokens'))
        return Promise.resolve(
          response({
            object: 'response.input_tokens',
            input_tokens: 32_000,
          }),
        );
      if (init?.method === 'POST') {
        const ledger = JSON.parse(
          readFileSync(values.OPENAI_LOCAL_CANARY_LEDGER, 'utf8'),
        ) as {
          reservations: Array<{ terminal: boolean; responseId: string | null }>;
        };
        expect(
          ledger.reservations.filter((item) => !item.terminal),
        ).toHaveLength(1);
        expect(ledger.reservations.at(-1)?.responseId).toBeNull();
        if (typeof init.body !== 'string')
          throw new Error('Missing request body');
        const body = JSON.parse(init.body) as Record<string, unknown>;
        creates.push(body);
        sequence += 1;
        return Promise.resolve(
          body.background
            ? response({ id: `resp_${sequence}` })
            : response(completed(`resp_${sequence}`)),
        );
      }
      return Promise.resolve(
        response(completed(urlText(url).split('/').at(-1) ?? '')),
      );
    });
  });

  afterEach(async () => {
    jest.restoreAllMocks();
    // Only the exact mkdtemp-owned directory is eligible for recursive cleanup.
    if (
      resolve(directory).startsWith(resolve(tmpdir()) + sep) &&
      directory.includes('singulfit-openai-canary-test-')
    )
      await rm(directory, { recursive: true, force: true });
  });

  function response(payload: unknown, status = 200): Response {
    return new Response(JSON.stringify(payload), { status });
  }

  function urlText(url: Parameters<typeof fetch>[0]): string {
    if (typeof url === 'string') return url;
    if (url instanceof URL) return url.href;
    return url.url;
  }

  function generationRequests(): number {
    return jest
      .mocked(fetch)
      .mock.calls.filter(
        ([url, init]) =>
          urlText(url) === 'https://api.openai.com/v1/responses' &&
          init?.method === 'POST',
      ).length;
  }

  async function expectNoReservation(): Promise<void> {
    const text = await readFile(
      values.OPENAI_LOCAL_CANARY_LEDGER,
      'utf8',
    ).catch((error: unknown) => {
      if (
        error &&
        typeof error === 'object' &&
        'code' in error &&
        error.code === 'ENOENT'
      )
        return '{"reservations":[]}';
      throw error;
    });
    expect(
      (JSON.parse(text) as { reservations: unknown[] }).reservations,
    ).toHaveLength(0);
  }

  function completed(id: string, status = 'completed') {
    return {
      id,
      status,
      model: LOCAL_CANARY_LIMITS.snapshot,
      output_text: '{"synthetic":true}',
      usage: {
        input_tokens: 32_000,
        output_tokens: 12_000,
        total_tokens: 44_000,
        input_tokens_details: { cached_tokens: 1_000 },
        output_tokens_details: { reasoning_tokens: 200 },
      },
    };
  }

  function request(operation = 'synthetic-1', attempt = 1) {
    return {
      instructions: WORKOUT_PLANNING_V2_PROMPT.instructions,
      input: JSON.stringify({
        synthetic: true,
        authorization: 'EXPLICIT',
        weeklyFrequency: 3,
      }),
      requestId: `${operation}:attempt:${attempt}`,
      jsonSchema: WORKOUT_PLANNING_V2_PROMPT.schema,
    };
  }

  async function generate(
    gateway: OpenAIGateway,
    operation: string,
    attempt: number,
  ) {
    const id = await gateway.startBackgroundTextResponse(
      request(operation, attempt),
    );
    return gateway.retrieveTextResponse(id);
  }

  it.each([
    WORKOUT_PLANNING_V2_PROMPT_V12,
    WORKOUT_PLANNING_V2_PROMPT_V13,
    WORKOUT_PLANNING_V2_PROMPT_V14,
    WORKOUT_PLANNING_V2_PROMPT_V15,
  ])(
    'keeps financial enforcement for schema revision $version without changing limits',
    async (definition) => {
      const gateway = new OpenAIGateway(config);
      const id = await gateway.startBackgroundTextResponse({
        ...request(),
        instructions: definition.instructions,
        jsonSchema: definition.schema,
      });
      await gateway.retrieveTextResponse(id);
      expect(creates).toHaveLength(1);
      expect(creates[0]).toMatchObject({
        max_output_tokens: 12000,
        model: 'gpt-5.4-mini',
      });
      expect(LOCAL_CANARY_LIMITS.generations).toBe(13);
      expect(LOCAL_CANARY_LIMITS.calls).toBe(15);
    },
  );
  it('preserves all eight historical reservations and appends six initials plus only one global repair', async () => {
    const gateway = new OpenAIGateway(config);
    await generate(gateway, 'historical-v12-terminal', 1);
    for (let index = 0; index < 6; index += 1)
      await generate(gateway, `historical-v13-${index}`, 1);
    await generate(gateway, 'historical-v13-5', 2);
    const original = JSON.parse(
      await readFile(values.OPENAI_LOCAL_CANARY_LEDGER, 'utf8'),
    ) as { reservations: unknown[] };
    const historical = JSON.stringify(original.reservations);
    for (let operation = 0; operation < 6; operation += 1)
      for (const attempt of operation === 0 ? [1, 2] : [1]) {
        const result = await generate(
          gateway,
          `synthetic-${operation}`,
          attempt,
        );
        expect(result.result).toMatchObject({
          reasoningTokens: 200,
          cachedInputTokens: 1000,
        });
      }
    expect(creates).toHaveLength(15);
    await expect(generate(gateway, 'synthetic-1', 2)).rejects.toThrow(
      'one additional repair',
    );
    for (const body of creates)
      expect(body).toMatchObject({
        max_output_tokens: 12000,
        service_tier: 'default',
        truncation: 'disabled',
        model: 'gpt-5.4-mini',
      });
    const ledger = JSON.parse(
      await readFile(values.OPENAI_LOCAL_CANARY_LEDGER, 'utf8'),
    ) as {
      reservations: Array<{
        reservedMicroUsd: number;
        actualMicroUsd: number;
        terminal: boolean;
      }>;
    };
    expect(
      ledger.reservations.reduce((sum, item) => sum + item.reservedMicroUsd, 0),
    ).toBe(1_170_000);
    expect(JSON.stringify(ledger.reservations.slice(0, 8))).toBe(historical);
    expect(
      ledger.reservations.every(
        (item) => item.terminal && item.actualMicroUsd === 77325,
      ),
    ).toBe(true);
    await expect(generate(gateway, 'synthetic-7', 1)).rejects.toThrow(
      'ceiling',
    );
    await expect(generate(gateway, 'synthetic-0', 3)).rejects.toThrow(
      'attempt identity',
    );
    expect(creates).toHaveLength(15);
  });

  it('blocks the fourteenth operation even when the 15-create ceiling has not been reached', async () => {
    const gateway = new OpenAIGateway(config);
    for (let index = 0; index < 13; index += 1)
      await generate(gateway, `single-${index}`, 1);
    await expect(generate(gateway, 'eighth-operation', 1)).rejects.toThrow(
      'ceiling',
    );
    expect(creates).toHaveLength(13);
    expect(LOCAL_CANARY_LIMITS.budgetMicroUsd).toBe(1_200_000);
  });

  it('refuses an insufficient or excessive budget before generation, without a pending reservation', async () => {
    values.OPENAI_LOCAL_CANARY_BUDGET_USD = '0.07';
    await expect(generate(new OpenAIGateway(config), 'low', 1)).rejects.toThrow(
      'ceiling',
    );
    expect(generationRequests()).toBe(0);
    await expectNoReservation();
    values.OPENAI_LOCAL_CANARY_BUDGET_USD = '1.21';
    await expect(
      generate(new OpenAIGateway(config), 'high', 1),
    ).rejects.toThrow('1.20');
    expect(generationRequests()).toBe(0);
    await expectNoReservation();
  });

  it('reserves repair separately and blocks it when remaining budget is insufficient', async () => {
    values.OPENAI_LOCAL_CANARY_BUDGET_USD = '0.10';
    const gateway = new OpenAIGateway(config);
    await generate(gateway, 'one', 1);
    await expect(generate(gateway, 'one', 2)).rejects.toThrow('ceiling');
    expect(creates).toHaveLength(1);
  });

  it('serializes pending background generations across gateway instances and survives restart', async () => {
    const first = new OpenAIGateway(config);
    const id = await first.startBackgroundTextResponse(request());
    await expect(
      new OpenAIGateway(config).startBackgroundTextResponse(request('second')),
    ).rejects.toThrow('concurrency');
    await first.retrieveTextResponse(id);
    await expect(
      new OpenAIGateway(config).startBackgroundTextResponse(request()),
    ).rejects.toThrow('recreation');
    await expect(
      generate(new OpenAIGateway(config), 'second', 1),
    ).resolves.toMatchObject({ status: 'completed' });
    expect(creates).toHaveLength(2);
  });

  it('does not recreate an ambiguous create after timeout or permit another generation', async () => {
    jest.mocked(fetch).mockImplementation((url) => {
      if (urlText(url).endsWith('/input_tokens'))
        return Promise.resolve(
          response({ object: 'response.input_tokens', input_tokens: 100 }),
        );
      return Promise.reject(new Error('synthetic lost ACK / timeout'));
    });
    await expect(
      new OpenAIGateway(config).startBackgroundTextResponse(request()),
    ).rejects.toThrow('lost ACK');
    await expect(
      new OpenAIGateway(config).startBackgroundTextResponse(request()),
    ).rejects.toThrow('recreation');
    await expect(
      new OpenAIGateway(config).startBackgroundTextResponse(request('second')),
    ).rejects.toThrow('concurrency');
    expect(generationRequests()).toBe(1);
  });

  it.each([32001, -1, 1.5])(
    'blocks provider-counted input %s before generation',
    async (count) => {
      jest
        .mocked(fetch)
        .mockResolvedValue(
          response({ object: 'response.input_tokens', input_tokens: count }),
        );
      await expect(
        generate(new OpenAIGateway(config), 'over', 1),
      ).rejects.toThrow('input token count');
      expect(fetch).toHaveBeenCalledTimes(1);
      expect(generationRequests()).toBe(0);
      await expectNoReservation();
    },
  );

  it('blocks oversized input locally without HTTP and never truncates safety context', async () => {
    await expect(
      new OpenAIGateway(config).startBackgroundTextResponse({
        ...request(),
        input: 'lesão restrição equipamento '.repeat(20000),
      }),
    ).rejects.toThrow('exceeds 32000');
    expect(fetch).not.toHaveBeenCalled();
    await expectNoReservation();
  });

  it.each(['http', 'timeout', 'invalid-object', 'invalid-json'])(
    'does not reserve or generate on an input-count %s failure',
    async (failure) => {
      const timeout = jest.spyOn(AbortSignal, 'timeout');
      jest.mocked(fetch).mockImplementation(() => {
        if (failure === 'timeout')
          return Promise.reject(
            new DOMException('Synthetic count timeout', 'TimeoutError'),
          );
        if (failure === 'http')
          return Promise.resolve(
            response({ error: 'synthetic count unavailable' }, 503),
          );
        if (failure === 'invalid-json')
          return Promise.resolve(new Response('{invalid', { status: 200 }));
        return Promise.resolve(
          response({ object: 'wrong', input_tokens: 100 }),
        );
      });
      await expect(
        generate(new OpenAIGateway(config), 'count-failure', 1),
      ).rejects.toThrow();
      expect(timeout).toHaveBeenCalledWith(5000);
      expect(generationRequests()).toBe(0);
      await expectNoReservation();
    },
  );

  it.each(['incomplete', 'failed', 'cancelled'])(
    'accounts terminal %s usage without returning partial text as a valid candidate',
    async (status) => {
      const gateway = new OpenAIGateway(config);
      const id = await gateway.startBackgroundTextResponse(request());
      jest
        .mocked(fetch)
        .mockImplementation(() =>
          Promise.resolve(response(completed(id, status))),
        );
      const result = await gateway.retrieveTextResponse(id);
      expect(result).toMatchObject({
        status,
        result: { outputText: '', totalTokens: 44000 },
      });
      await expect(gateway.retrieveTextResponse(id)).resolves.toEqual(result);
    },
  );

  it('rejects synchronous incomplete output while preserving its cost reservation', async () => {
    jest
      .mocked(fetch)
      .mockImplementation((url) =>
        Promise.resolve(
          urlText(url).endsWith('/input_tokens')
            ? response({ object: 'response.input_tokens', input_tokens: 100 })
            : response(completed('resp_sync', 'incomplete')),
        ),
      );
    await expect(
      new OpenAIGateway(config).createTextResponse(request()),
    ).rejects.toThrow('partial plan rejected');
    await expect(
      new OpenAIGateway(config).createTextResponse(request()),
    ).rejects.toThrow('recreation');
  });

  it.each([
    'OPENAI_LOCAL_CANARY_AUTHORIZED',
    'OPENAI_MODEL_TEXT',
    'OPENAI_TEXT_INPUT_COST_PER_1M_USD',
    'NODE_ENV',
  ])('fails closed for invalid %s before network', async (key) => {
    values[key] = 'invalid';
    await expect(
      generate(new OpenAIGateway(config), 'invalid', 1),
    ).rejects.toThrow('configuration invalid');
    expect(fetch).not.toHaveBeenCalled();
  });

  it('refuses unknown provider identities and corrupted or crash-locked ledgers without generation', async () => {
    await expect(
      new OpenAIGateway(config).retrieveTextResponse('resp_foreign'),
    ).rejects.toThrow('outside');
    await writeFile(values.OPENAI_LOCAL_CANARY_LEDGER, '{broken');
    await expect(
      generate(new OpenAIGateway(config), 'broken', 1),
    ).rejects.toThrow();
    await writeFile(values.OPENAI_LOCAL_CANARY_LEDGER + '.lock', 'crash');
    await expect(
      generate(new OpenAIGateway(config), 'locked', 1),
    ).rejects.toThrow('no automatic takeover');
    expect(generationRequests()).toBe(0);
  });

  it('rejects a missing repair predecessor and a concurrent reservation without spending', async () => {
    const first = new OpenAILocalCanaryGuard(config);
    const second = new OpenAILocalCanaryGuard(config);
    await expect(
      first.reserve('orphan:attempt:2', 'gpt-5.4-mini'),
    ).rejects.toThrow('one initial');
    const results = await Promise.allSettled([
      first.reserve('first:attempt:1', 'gpt-5.4-mini'),
      second.reserve('second:attempt:1', 'gpt-5.4-mini'),
    ]);
    expect(results.filter((item) => item.status === 'fulfilled')).toHaveLength(
      1,
    );
    expect(fetch).not.toHaveBeenCalled();
  });

  it('binds usage prices to the actual returned model including the supported snapshot', () => {
    const usage = new AIUsageService({} as PrismaService, config);
    expect(
      usage
        .estimateCost(
          AIJobType.TEXT,
          32000,
          12000,
          LOCAL_CANARY_LIMITS.snapshot,
        )
        .toString(),
    ).toBe('0.078');
    expect(() =>
      usage.estimateCost(AIJobType.TEXT, 100, 100, 'gpt-6.1-sol'),
    ).toThrow('model/pricing mismatch');
  });

  it('preserves usage when a completed response has no usable candidate', async () => {
    const gateway = new OpenAIGateway(config);
    const id = await gateway.startBackgroundTextResponse(request());
    jest.mocked(fetch).mockImplementation(() =>
      Promise.resolve(
        response({
          ...completed(id),
          output_text: '',
          output: [],
        }),
      ),
    );
    await expect(gateway.retrieveTextResponse(id)).resolves.toMatchObject({
      status: 'completed',
      result: { outputText: '', totalTokens: 44000 },
    });
    const ledger = JSON.parse(
      await readFile(values.OPENAI_LOCAL_CANARY_LEDGER, 'utf8'),
    ) as {
      reservations: Array<{ actualMicroUsd: number; terminal: boolean }>;
    };
    expect(ledger.reservations[0]).toMatchObject({
      terminal: true,
      actualMicroUsd: 77325,
    });
  });

  it('keeps an unexpected synchronous in-progress result reserved and blocks another create', async () => {
    jest
      .mocked(fetch)
      .mockImplementation((url) =>
        Promise.resolve(
          urlText(url).endsWith('/input_tokens')
            ? response({ object: 'response.input_tokens', input_tokens: 100 })
            : response(completed('resp_pending', 'in_progress')),
        ),
      );
    await expect(
      new OpenAIGateway(config).createTextResponse(request()),
    ).rejects.toThrow('partial plan rejected');
    await expect(
      new OpenAIGateway(config).createTextResponse(request('another')),
    ).rejects.toThrow('concurrency');
    expect(generationRequests()).toBe(1);
  });

  it('halts the ledger if terminal provider usage changes during replay', async () => {
    const gateway = new OpenAIGateway(config);
    const id = await gateway.startBackgroundTextResponse(request());
    await gateway.retrieveTextResponse(id);
    jest.mocked(fetch).mockImplementation((url) =>
      Promise.resolve(
        urlText(url).endsWith('/input_tokens')
          ? response({ object: 'response.input_tokens', input_tokens: 100 })
          : response({
              ...completed(id),
              usage: {
                input_tokens: 100,
                output_tokens: 100,
                total_tokens: 200,
              },
            }),
      ),
    );
    await expect(gateway.retrieveTextResponse(id)).rejects.toThrow(
      'ledger halted',
    );
    await expect(
      gateway.startBackgroundTextResponse(request('another')),
    ).rejects.toThrow('ledger halted');
  });

  it('fails closed if a ledger is configured but enforced mode is accidentally omitted', async () => {
    delete values.OPENAI_LOCAL_CANARY_MODE;
    await expect(
      new OpenAIGateway(config).startBackgroundTextResponse(request()),
    ).rejects.toThrow('without ENFORCED');
    expect(fetch).not.toHaveBeenCalled();
  });

  it('does not release an acknowledged pending reservation when a later input count fails', async () => {
    const gateway = new OpenAIGateway(config);
    await gateway.startBackgroundTextResponse(request('pending'));
    const before = await readFile(values.OPENAI_LOCAL_CANARY_LEDGER, 'utf8');
    jest
      .mocked(fetch)
      .mockRejectedValue(new DOMException('Synthetic timeout', 'TimeoutError'));
    await expect(
      gateway.startBackgroundTextResponse(request('next')),
    ).rejects.toThrow();
    expect(await readFile(values.OPENAI_LOCAL_CANARY_LEDGER, 'utf8')).toBe(
      before,
    );
    expect(generationRequests()).toBe(1);
  });
});
