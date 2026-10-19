import { ServiceUnavailableException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createHash } from 'node:crypto';
import { open, mkdir, readFile, unlink } from 'node:fs/promises';
import { isAbsolute, relative, resolve, sep } from 'node:path';
import { tmpdir } from 'node:os';
import type { OpenAIResponseResult } from './interfaces/openai.interface';

export const LOCAL_CANARY_LIMITS = Object.freeze({
  model: 'gpt-5.4-mini',
  snapshot: 'gpt-5.4-mini-2026-03-17',
  inputTokens: 32_000,
  outputTokens: 12_000,
  calls: 15,
  generations: 13,
  budgetMicroUsd: 1_200_000,
  reservationMicroUsd: 78_000,
  inputUsdPerMillion: '0.75',
  outputUsdPerMillion: '4.50',
});

/** Explicitly authorized local V15 battery; historical reservations are immutable. */
export const WORKOUT_CANARY_LIMITS = Object.freeze({
  ...LOCAL_CANARY_LIMITS,
  model: 'gpt-5.4',
  snapshot: 'gpt-5.4-2026-03-05',
  calls: 26,
  generations: 19,
  budgetMicroUsd: 3_500_000,
  reservationMicroUsd: 260_000,
  inputUsdPerMillion: '2.50',
  outputUsdPerMillion: '15.00',
});

interface Reservation {
  model?: string;
  key: string;
  operation: string;
  attempt: 1 | 2;
  reservedMicroUsd: number;
  responseId: string | null;
  terminal: boolean;
  terminalDigest: string | null;
  actualMicroUsd: number | null;
  inputTokens: number | null;
  outputTokens: number | null;
  reasoningTokens: number | null;
  cachedInputTokens: number | null;
}

interface Ledger {
  version: 1;
  model: string;
  halted: boolean;
  reservations: Reservation[];
}

/** Explicit local-test opt-in only. Never a production routing or quota policy.
 * Reservations are never refunded, including provider errors and crashes.
 * A stale file lock or ambiguous create fails closed; no automatic takeover.
 */
export class OpenAILocalCanaryGuard {
  constructor(private readonly config: ConfigService) {}

  private limits() {
    return this.config.get<string>('OPENAI_WORKOUT_MODEL') === 'gpt-5.4'
      ? WORKOUT_CANARY_LIMITS
      : LOCAL_CANARY_LIMITS;
  }

  enabled(): boolean {
    if (this.config.get<string>('OPENAI_LOCAL_CANARY_MODE') === 'ENFORCED')
      return true;
    const ledger = this.config.get<string>('OPENAI_LOCAL_CANARY_LEDGER');
    if (typeof ledger === 'string' && isAbsolute(ledger))
      this.block('Local canary ledger configured without ENFORCED mode');
    return false;
  }

  assertConfiguration(model: string): void {
    const limits = this.limits();
    const full = limits.model === 'gpt-5.4';
    if (
      this.config.get<string>('NODE_ENV') !== 'test' ||
      this.config.get<string>('OPENAI_LOCAL_CANARY_MODE') !== 'ENFORCED' ||
      this.config.get<string>('OPENAI_LOCAL_CANARY_AUTHORIZED') !== 'YES' ||
      model !== limits.model ||
      (full &&
        this.config.get<string>('OPENAI_LOCAL_CANARY_WORKOUT_AUTHORIZED') !==
          'YES') ||
      Number(
        this.config.get<string>(
          full
            ? 'OPENAI_WORKOUT_INPUT_COST_PER_1M_USD'
            : 'OPENAI_TEXT_INPUT_COST_PER_1M_USD',
        ),
      ) !== Number(limits.inputUsdPerMillion) ||
      Number(
        this.config.get<string>(
          full
            ? 'OPENAI_WORKOUT_OUTPUT_COST_PER_1M_USD'
            : 'OPENAI_TEXT_OUTPUT_COST_PER_1M_USD',
        ),
      ) !== Number(limits.outputUsdPerMillion)
    )
      this.block(
        'Local canary authorization/model/pricing configuration invalid',
      );
    this.path();
  }

  async reserve(requestId: string, model: string): Promise<string> {
    this.assertConfiguration(model);
    const limits = this.limits();
    const match = /^(.*):attempt:([12])$/u.exec(requestId);
    if (!match?.[1]) this.block('Canary requires a durable attempt identity');
    const operation = this.digest(match[1]);
    const attempt = Number(match[2]) as 1 | 2;
    const key = this.digest(requestId);
    const configuredBudget =
      this.config.get<string>('OPENAI_LOCAL_CANARY_BUDGET_USD') ?? '1.20';
    if (!/^\d+(?:\.\d{1,6})?$/u.test(configuredBudget))
      this.block('Invalid canary budget');
    const budgetMicroUsd = Math.round(Number(configuredBudget) * 1_000_000);
    if (
      !Number.isSafeInteger(budgetMicroUsd) ||
      budgetMicroUsd <= 0 ||
      budgetMicroUsd > limits.budgetMicroUsd
    )
      this.block(
        limits.model === 'gpt-5.4'
          ? 'Canary budget cannot exceed USD 3.50'
          : 'Canary budget cannot exceed USD 1.20',
      );
    await this.mutate((ledger) => {
      if (limits.model === 'gpt-5.4') {
        const historical = ledger.reservations.slice(0, 14);
        if (
          historical.length !== 14 ||
          historical.some(
            (item) => item.model !== undefined || !item.terminal,
          ) ||
          new Set(historical.map((item) => item.operation)).size !== 13
        )
          this.block('Original fourteen terminal reservations required');
      } else if (ledger.reservations.some((item) => item.model !== undefined)) {
        this.block(
          'Mixed-model ledger cannot resume the earlier Mini authorization',
        );
      }
      if (ledger.halted)
        this.block('Canary ledger halted; reconciliation required');
      if (ledger.reservations.some((item) => item.key === key))
        this.block(
          'Canary create already reserved; automatic recreation blocked',
        );
      if (ledger.reservations.some((item) => !item.terminal))
        this.block(
          'Canary concurrency limit: pending or ambiguous provider call',
        );
      const previous = ledger.reservations.filter(
        (item) => item.operation === operation,
      );
      if (
        limits.model === 'gpt-5.4' &&
        previous.some((item) => item.model !== 'gpt-5.4')
      )
        this.block('Historical operations cannot be repaired with a new model');
      // V14 authorization appends to the eight immutable historical creates.
      // One repair for the entire new six-operation battery, not one per profile.
      if (
        limits.model !== 'gpt-5.4' &&
        attempt === 2 &&
        ledger.reservations.length >= 8 &&
        ledger.reservations.slice(8).some((item) => item.attempt === 2)
      )
        this.block('V14 battery permits only one additional repair');
      if (
        (attempt === 1 && previous.length !== 0) ||
        (attempt === 2 && (previous.length !== 1 || previous[0].attempt !== 1))
      )
        this.block(
          'Canary allows one initial generation and at most one repair',
        );
      const operations = new Set(
        ledger.reservations.map((item) => item.operation),
      );
      if (
        (!operations.has(operation) && operations.size >= limits.generations) ||
        ledger.reservations.length >= limits.calls ||
        ledger.reservations.reduce(
          (sum, item) => sum + item.reservedMicroUsd,
          0,
        ) +
          limits.reservationMicroUsd >
          budgetMicroUsd
      )
        this.block('Canary call/generation/budget ceiling reached');
      ledger.reservations.push({
        ...(limits.model === 'gpt-5.4' ? { model: limits.model } : {}),
        key,
        operation,
        attempt,
        reservedMicroUsd: limits.reservationMicroUsd,
        responseId: null,
        terminal: false,
        terminalDigest: null,
        actualMicroUsd: null,
        inputTokens: null,
        outputTokens: null,
        reasoningTokens: null,
        cachedInputTokens: null,
      });
    });
    return key;
  }

  async acknowledge(key: string, responseId: string): Promise<void> {
    if (!/^resp_[a-zA-Z0-9_-]+$/u.test(responseId))
      this.block('Invalid canary provider response identity');
    await this.mutate((ledger) => {
      const item = ledger.reservations.find((entry) => entry.key === key);
      if (
        !item ||
        item.responseId ||
        ledger.reservations.some((entry) => entry.responseId === responseId)
      )
        this.block('Invalid canary provider acknowledgement');
      item.responseId = responseId;
    });
  }

  async assertOwned(responseId: string): Promise<void> {
    await this.mutate((ledger) => {
      if (ledger.halted)
        this.block('Canary ledger halted; reconciliation required');
      if (!ledger.reservations.some((item) => item.responseId === responseId))
        this.block('Provider response is outside this local canary');
    });
  }

  async finish(
    responseId: string,
    result: OpenAIResponseResult,
  ): Promise<void> {
    let invalid = false;
    await this.mutate((ledger) => {
      if (ledger.halted)
        this.block('Canary ledger halted; reconciliation required');
      const item = ledger.reservations.find(
        (entry) => entry.responseId === responseId,
      );
      if (!item) this.block('Unknown canary response');
      const limits =
        item.model === 'gpt-5.4' ? WORKOUT_CANARY_LIMITS : LOCAL_CANARY_LIMITS;
      const digest = this.digest(JSON.stringify(result));
      if (item.terminal) {
        if (item.terminalDigest !== digest) {
          ledger.halted = true;
          invalid = true;
        }
        return;
      }
      invalid =
        (result.model !== limits.model && result.model !== limits.snapshot) ||
        result.promptTokens > limits.inputTokens ||
        result.completionTokens > limits.outputTokens;
      item.terminal = true;
      item.terminalDigest = digest;
      item.inputTokens = result.promptTokens;
      item.outputTokens = result.completionTokens;
      item.reasoningTokens = result.reasoningTokens ?? null;
      item.cachedInputTokens = result.cachedInputTokens ?? null;
      const cached = result.cachedInputTokens ?? 0;
      if (
        cached > result.promptTokens ||
        (result.reasoningTokens ?? 0) > result.completionTokens
      ) {
        invalid = true;
      }
      // Standard price, including observed cache hits. Reservation is never refunded.
      item.actualMicroUsd = Math.ceil(
        (result.promptTokens - cached) * Number(limits.inputUsdPerMillion) +
          cached * (item.model === 'gpt-5.4' ? 0.25 : 0.075) +
          result.completionTokens * Number(limits.outputUsdPerMillion),
      );
      ledger.halted ||= invalid || item.actualMicroUsd > item.reservedMicroUsd;
    });
    if (invalid) this.block('Canary model/usage mismatch; ledger halted');
  }

  private path(): string {
    const value = this.config.get<string>('OPENAI_LOCAL_CANARY_LEDGER') ?? '';
    const base = resolve(tmpdir());
    const path = resolve(value);
    const child = relative(base, path);
    if (
      !isAbsolute(value) ||
      !child ||
      child.startsWith(`..${sep}`) ||
      isAbsolute(child) ||
      !/^singulfit-openai-canary-[^\\/]+[\\/]ledger\.json$/u.test(child)
    )
      this.block('Canary ledger must be in its own local temporary directory');
    return path;
  }

  private async mutate(change: (ledger: Ledger) => void): Promise<void> {
    const path = this.path();
    await mkdir(resolve(path, '..'), { recursive: true, mode: 0o700 });
    const lock = await open(`${path}.lock`, 'wx', 0o600).catch(() =>
      this.block('Canary ledger locked; no automatic takeover'),
    );
    try {
      let ledger: Ledger;
      try {
        const text = await readFile(path, 'utf8');
        // The private ledger is validated before casting, never treated as state
        // from the model or a user-supplied payload.
        const parsed: unknown = JSON.parse(text);
        if (!this.validLedger(parsed)) this.block('Invalid canary ledger');
        ledger = parsed;
      } catch (error: unknown) {
        if (
          !error ||
          typeof error !== 'object' ||
          !('code' in error) ||
          error.code !== 'ENOENT'
        )
          throw error;
        if (this.limits().model === 'gpt-5.4')
          this.block('Original ledger required; never recreate');
        ledger = {
          version: 1,
          model: LOCAL_CANARY_LIMITS.model,
          halted: false,
          reservations: [],
        };
      }
      change(ledger);
      const file = await open(path, 'w', 0o600);
      try {
        await file.writeFile(JSON.stringify(ledger));
        await file.sync();
      } finally {
        await file.close();
      }
    } finally {
      await lock.close();
      await unlink(`${path}.lock`);
    }
  }

  private validLedger(value: unknown): value is Ledger {
    if (
      !value ||
      typeof value !== 'object' ||
      !('version' in value) ||
      value.version !== 1 ||
      !('model' in value) ||
      value.model !== LOCAL_CANARY_LIMITS.model ||
      !('halted' in value) ||
      typeof value.halted !== 'boolean' ||
      !('reservations' in value) ||
      !Array.isArray(value.reservations)
    )
      return false;
    const keys = new Set<string>();
    const ids = new Set<string>();
    return value.reservations.every((item: unknown) => {
      if (!item || typeof item !== 'object') return false;
      const row = item as Record<string, unknown>;
      const valid =
        typeof row.key === 'string' &&
        /^[a-f0-9]{64}$/u.test(row.key) &&
        !keys.has(row.key) &&
        typeof row.operation === 'string' &&
        /^[a-f0-9]{64}$/u.test(row.operation) &&
        (row.attempt === 1 || row.attempt === 2) &&
        (row.model === 'gpt-5.4'
          ? row.reservedMicroUsd === WORKOUT_CANARY_LIMITS.reservationMicroUsd
          : row.model === undefined &&
            row.reservedMicroUsd === LOCAL_CANARY_LIMITS.reservationMicroUsd) &&
        typeof row.terminal === 'boolean' &&
        (row.responseId === null ||
          (typeof row.responseId === 'string' &&
            /^resp_[a-zA-Z0-9_-]+$/u.test(row.responseId) &&
            !ids.has(row.responseId))) &&
        (row.terminal
          ? typeof row.terminalDigest === 'string' &&
            typeof row.actualMicroUsd === 'number' &&
            Number.isSafeInteger(row.actualMicroUsd) &&
            typeof row.inputTokens === 'number' &&
            Number.isSafeInteger(row.inputTokens) &&
            typeof row.outputTokens === 'number' &&
            Number.isSafeInteger(row.outputTokens)
          : row.terminalDigest === null && row.actualMicroUsd === null);
      if (valid && typeof row.key === 'string') {
        keys.add(row.key);
        if (typeof row.responseId === 'string') ids.add(row.responseId);
      }
      return valid;
    });
  }

  private digest(value: string): string {
    return createHash('sha256').update(value).digest('hex');
  }

  private block(message: string): never {
    throw new ServiceUnavailableException(message);
  }
}
