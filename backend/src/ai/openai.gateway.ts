import {
  BadGatewayException,
  BadRequestException,
  Injectable,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { getEncoding } from 'js-tiktoken';
import {
  LOCAL_CANARY_LIMITS,
  OpenAILocalCanaryGuard,
} from './openai-local-canary.guard';
import {
  OpenAIJsonSchema,
  OpenAIModelCapability,
  OpenAIResponseResult,
  OpenAITextRequest,
  OpenAIVisionRequest,
  OpenAIBackgroundResponse,
} from './interfaces/openai.interface';

const OPENAI_RESPONSES_URL = 'https://api.openai.com/v1/responses';

@Injectable()
export class OpenAIGateway {
  private readonly canary: OpenAILocalCanaryGuard;
  private canaryEncoding?: import('js-tiktoken').Tiktoken;
  constructor(private readonly configService: ConfigService) {
    this.canary = new OpenAILocalCanaryGuard(configService);
  }

  getRequestedTextModel(schemaName?: string): string {
    if (schemaName === 'workout_weekly_program_v15') {
      const workout = this.configService
        .get<string>('OPENAI_WORKOUT_MODEL')
        ?.trim();
      if (workout) return workout;
    }
    return this.getModel('TEXT');
  }

  /** Responses REST supports background/retrieve; no SDK or create retry is used. */
  async startBackgroundTextResponse(
    request: OpenAITextRequest,
  ): Promise<string> {
    const model = this.getRequestedTextModel(request.jsonSchema?.name);
    if (request.expectedModel && request.expectedModel !== model)
      throw new ServiceUnavailableException(
        'Durable repair model configuration changed',
      );
    const body: Record<string, unknown> = {
      model,
      instructions: this.requireText(request.instructions, 'Instruções'),
      input: this.requireText(request.input, 'Entrada'),
      background: true,
      store: true,
      ...(request.jsonSchema
        ? { text: { format: this.createJsonSchemaFormat(request.jsonSchema) } }
        : {}),
      metadata: { ai_job_id: request.requestId },
    };
    const reservation = this.canary.enabled()
      ? await this.prepareCanary(request.requestId, body)
      : null;
    const response = await fetch(OPENAI_RESPONSES_URL, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${this.getRequiredConfig('OPENAI_API_KEY')}`,
        'Content-Type': 'application/json',
        'X-Client-Request-Id': request.requestId,
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(this.requestTimeout(request.timeoutMs)),
    });
    const payload = await this.readJson(response);
    if (
      !response.ok ||
      !this.isRecord(payload) ||
      typeof payload.id !== 'string' ||
      !/^resp_[a-zA-Z0-9_-]+$/u.test(payload.id)
    )
      throw new BadGatewayException(
        'Background response creation was not acknowledged',
      );
    if (reservation) await this.canary.acknowledge(reservation, payload.id);
    return payload.id;
  }

  async retrieveTextResponse(
    responseId: string,
  ): Promise<OpenAIBackgroundResponse> {
    if (!/^resp_[a-zA-Z0-9_-]+$/u.test(responseId))
      throw new BadRequestException('Invalid provider response identity');
    if (this.canary.enabled()) {
      this.canary.assertConfiguration(
        this.getRequestedTextModel('workout_weekly_program_v15'),
      );
      await this.canary.assertOwned(responseId);
    }
    const response = await fetch(
      `${OPENAI_RESPONSES_URL}/${encodeURIComponent(responseId)}`,
      {
        headers: {
          Authorization: `Bearer ${this.getRequiredConfig('OPENAI_API_KEY')}`,
        },
        signal: AbortSignal.timeout(5_000),
      },
    );
    const payload = await this.readJson(response);
    if (!response.ok || !this.isRecord(payload) || payload.id !== responseId)
      throw new BadGatewayException('Background response retrieval failed');
    const status = payload.status;
    if (
      status !== 'queued' &&
      status !== 'in_progress' &&
      status !== 'completed' &&
      status !== 'failed' &&
      status !== 'cancelled' &&
      status !== 'incomplete'
    )
      throw new BadGatewayException('Invalid background response status');
    const result =
      status === 'completed' || this.isRecord(payload.usage)
        ? this.parseResponse(payload, status !== 'completed')
        : undefined;
    if (
      this.canary.enabled() &&
      result &&
      status !== 'queued' &&
      status !== 'in_progress'
    )
      await this.canary.finish(responseId, result);
    return {
      responseId,
      status,
      ...(status === 'completed' || this.isRecord(payload.usage)
        ? { result }
        : {}),
    };
  }

  async cancelTextResponse(responseId: string): Promise<void> {
    if (!/^resp_[a-zA-Z0-9_-]+$/u.test(responseId))
      throw new BadRequestException('Invalid provider response identity');
    if (this.canary.enabled()) {
      this.canary.assertConfiguration(
        this.getRequestedTextModel('workout_weekly_program_v15'),
      );
      await this.canary.assertOwned(responseId);
    }
    const response = await fetch(
      `${OPENAI_RESPONSES_URL}/${encodeURIComponent(responseId)}/cancel`,
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${this.getRequiredConfig('OPENAI_API_KEY')}`,
        },
        signal: AbortSignal.timeout(5_000),
      },
    );
    if (!response.ok)
      throw new BadGatewayException('Background cancellation failed');
  }

  createTextResponse(
    request: OpenAITextRequest,
  ): Promise<OpenAIResponseResult> {
    return this.createResponse('TEXT', {
      instructions: this.requireText(request.instructions, 'Instruções'),
      input: this.requireText(request.input, 'Entrada'),
      requestId: request.requestId,
      timeoutMs: this.requestTimeout(request.timeoutMs),
      text: request.jsonSchema
        ? {
            format: this.createJsonSchemaFormat(request.jsonSchema),
          }
        : undefined,
    });
  }

  createVisionResponse(
    request: OpenAIVisionRequest,
  ): Promise<OpenAIResponseResult> {
    const imageUrl = this.validateImageUrl(request.imageUrl);

    return this.createResponse('VISION', {
      instructions: this.requireText(request.instructions, 'Instruções'),
      input: [
        {
          role: 'user',
          content: [
            {
              type: 'input_text',
              text: this.requireText(request.input, 'Entrada'),
            },
            {
              type: 'input_image',
              image_url: imageUrl,
            },
          ],
        },
      ],
      requestId: request.requestId,
      timeoutMs: this.requestTimeout(request.timeoutMs),
      text: request.jsonSchema
        ? {
            format: this.createJsonSchemaFormat(request.jsonSchema),
          }
        : undefined,
    });
  }

  private async createResponse(
    capability: OpenAIModelCapability,
    request: {
      instructions: string;
      input: string | Array<Record<string, unknown>>;
      requestId: string;
      timeoutMs: number;
      text?: {
        format: {
          type: 'json_schema';
          name: string;
          description?: string;
          strict: true;
          schema: Record<string, unknown>;
        };
      };
    },
  ): Promise<OpenAIResponseResult> {
    const apiKey = this.getRequiredConfig('OPENAI_API_KEY');
    const model =
      capability === 'TEXT'
        ? this.getRequestedTextModel(request.text?.format.name)
        : this.getModel(capability);
    const body: Record<string, unknown> = {
      model,
      instructions: request.instructions,
      input: request.input,
      text: request.text,
      store: false,
      metadata: { ai_job_id: request.requestId },
    };
    if (this.canary.enabled() && capability !== 'TEXT')
      throw new ServiceUnavailableException(
        'Local Workout canary only accepts text',
      );
    const reservation = this.canary.enabled()
      ? await this.prepareCanary(request.requestId, body)
      : null;
    let response: Response;

    try {
      response = await fetch(OPENAI_RESPONSES_URL, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${apiKey}`,
          'Content-Type': 'application/json',
          Accept: 'application/json',
          'X-Client-Request-Id': request.requestId,
        },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(request.timeoutMs),
      });
    } catch {
      throw new BadGatewayException('Não foi possível comunicar com a OpenAI');
    }

    const payload = await this.readJson(response);

    if (!response.ok) {
      const requestId = response.headers.get('x-request-id');
      const suffix = requestId ? `, request ${requestId}` : '';

      throw new BadGatewayException(
        `OpenAI rejeitou a solicitação (${response.status}${suffix})`,
      );
    }

    if (reservation && this.isRecord(payload) && typeof payload.id === 'string')
      await this.canary.acknowledge(reservation, payload.id);
    if (
      reservation &&
      this.isRecord(payload) &&
      payload.status !== 'completed'
    ) {
      if (
        typeof payload.status === 'string' &&
        ['incomplete', 'failed', 'cancelled'].includes(payload.status) &&
        this.isRecord(payload.usage)
      )
        await this.canary.finish(
          String(payload.id),
          this.parseResponse(payload, true),
        );
      throw new BadGatewayException(
        'Canary response incomplete; partial plan rejected',
      );
    }
    const result = this.parseResponse(payload);
    if (reservation) await this.canary.finish(result.responseId, result);
    return result;
  }

  private async prepareCanary(
    requestId: string,
    body: Record<string, unknown>,
  ): Promise<string | null> {
    if (!this.canary.enabled()) return null;
    const model = String(body.model);
    const key = this.getRequiredConfig('OPENAI_API_KEY');
    this.canary.assertConfiguration(model);
    if (
      !this.isRecord(body.text) ||
      !this.isRecord(body.text.format) ||
      ![
        'workout_plan_v2_v12',
        'workout_plan_v2_v13',
        'workout_plan_draft_v14',
        'workout_weekly_program_v15',
      ].includes(String(body.text.format.name)) ||
      typeof body.input !== 'string'
    )
      throw new ServiceUnavailableException(
        'Local canary requires the versioned V12/V13 text schema',
      );
    this.canaryEncoding ??= getEncoding('o200k_base');
    const localTokens = this.canaryEncoding.encode(
      JSON.stringify({
        instructions: body.instructions,
        input: body.input,
        text: body.text,
      }),
      [],
    ).length;
    if (localTokens > LOCAL_CANARY_LIMITS.inputTokens)
      throw new ServiceUnavailableException(
        'Local canary input exceeds 32000 tokens',
      );
    body.max_output_tokens = LOCAL_CANARY_LIMITS.outputTokens;
    body.service_tier = 'default';
    body.truncation = 'disabled';
    if (model === 'gpt-5.4') body.reasoning = { effort: 'medium' };
    // Authoritative full-input count includes instructions and Structured Outputs.
    // No generation is attempted on a count error or an over-limit request.
    const counted = await fetch(`${OPENAI_RESPONSES_URL}/input_tokens`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${key}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        model,
        instructions: body.instructions,
        input: body.input,
        text: body.text,
      }),
      signal: AbortSignal.timeout(5_000),
    });
    const count = await this.readJson(counted);
    if (
      !counted.ok ||
      !this.isRecord(count) ||
      count.object !== 'response.input_tokens' ||
      !this.isNonNegativeInteger(count.input_tokens) ||
      Number(count.input_tokens) > LOCAL_CANARY_LIMITS.inputTokens
    )
      throw new ServiceUnavailableException(
        'Canary input token count failed or exceeds 32000; creation blocked',
      );
    // Count failures cannot create pending financial state. Only a confirmed
    // count reaches the durable, atomic reservation immediately before creation.
    return this.canary.reserve(requestId, model);
  }

  private parseResponse(
    payload: unknown,
    allowEmptyOutput = false,
  ): OpenAIResponseResult {
    if (
      !this.isRecord(payload) ||
      typeof payload.id !== 'string' ||
      typeof payload.model !== 'string' ||
      !this.isRecord(payload.usage)
    ) {
      throw new BadGatewayException('Resposta inválida da OpenAI');
    }

    const promptTokens = payload.usage.input_tokens;
    const completionTokens = payload.usage.output_tokens;
    const totalTokens = payload.usage.total_tokens;

    if (
      !this.isNonNegativeInteger(promptTokens) ||
      !this.isNonNegativeInteger(completionTokens) ||
      !this.isNonNegativeInteger(totalTokens) ||
      totalTokens !== promptTokens + completionTokens
    ) {
      throw new BadGatewayException(
        'OpenAI não retornou contabilização válida de tokens',
      );
    }

    let outputText = '';
    if (!allowEmptyOutput) {
      try {
        outputText = this.extractOutputText(payload);
      } catch (error: unknown) {
        // Preserve billable usage on a malformed canary completion. The Workout
        // parser still rejects the empty candidate; no partial plan is accepted.
        if (!this.canary.enabled()) throw error;
      }
    }
    return {
      responseId: payload.id,
      model: payload.model,
      outputText,
      promptTokens,
      completionTokens,
      totalTokens,
      ...(this.isRecord(payload.usage.output_tokens_details) &&
      this.isNonNegativeInteger(
        payload.usage.output_tokens_details.reasoning_tokens,
      )
        ? {
            reasoningTokens: Number(
              payload.usage.output_tokens_details.reasoning_tokens,
            ),
          }
        : {}),
      ...(this.isRecord(payload.usage.input_tokens_details) &&
      this.isNonNegativeInteger(
        payload.usage.input_tokens_details.cached_tokens,
      )
        ? {
            cachedInputTokens: Number(
              payload.usage.input_tokens_details.cached_tokens,
            ),
          }
        : {}),
    };
  }

  private extractOutputText(payload: Record<string, unknown>): string {
    if (typeof payload.output_text === 'string' && payload.output_text.trim()) {
      return payload.output_text.trim();
    }

    if (!Array.isArray(payload.output)) {
      throw new BadGatewayException('OpenAI não retornou conteúdo textual');
    }

    const texts: string[] = [];

    for (const outputItem of payload.output) {
      if (!this.isRecord(outputItem) || !Array.isArray(outputItem.content)) {
        continue;
      }

      for (const contentItem of outputItem.content) {
        if (
          this.isRecord(contentItem) &&
          contentItem.type === 'output_text' &&
          typeof contentItem.text === 'string' &&
          contentItem.text.trim()
        ) {
          texts.push(contentItem.text.trim());
        }
      }
    }

    if (texts.length === 0) {
      throw new BadGatewayException('OpenAI não retornou conteúdo textual');
    }

    return texts.join('\n');
  }

  private getModel(capability: OpenAIModelCapability): string {
    return this.getRequiredConfig(
      capability === 'TEXT' ? 'OPENAI_MODEL_TEXT' : 'OPENAI_MODEL_VISION',
    );
  }

  private validateImageUrl(value: string): string {
    const normalized = value.trim();

    if (
      /^data:image\/(?:jpeg|png|webp|gif);base64,[A-Za-z0-9+/]+={0,2}$/.test(
        normalized,
      )
    ) {
      return normalized;
    }

    let url: URL;

    try {
      url = new URL(normalized);
    } catch {
      throw new BadRequestException('URL da imagem inválida');
    }

    if (url.protocol !== 'https:') {
      throw new BadRequestException('URL da imagem deve utilizar HTTPS');
    }

    return url.toString();
  }

  private createJsonSchemaFormat(schema: OpenAIJsonSchema) {
    const name = this.requireText(schema.name, 'Nome do JSON Schema');

    if (!/^[A-Za-z0-9_-]{1,64}$/.test(name)) {
      throw new BadRequestException('Nome do JSON Schema inválido');
    }

    const description = schema.description?.trim();

    return {
      type: 'json_schema' as const,
      name,
      ...(description ? { description } : {}),
      strict: true as const,
      schema: schema.schema,
    };
  }

  private requireText(value: string, label: string): string {
    const normalized = value.trim();

    if (!normalized) {
      throw new BadRequestException(`${label} não informada`);
    }

    return normalized;
  }

  private requestTimeout(value: number | undefined): number {
    if (value === undefined) return 30_000;
    if (!Number.isInteger(value) || value < 100 || value > 30_000) {
      throw new BadRequestException('Timeout da OpenAI inválido');
    }
    return value;
  }

  private getRequiredConfig(key: string): string {
    const value = this.configService.get<string>(key)?.trim();

    if (!value) {
      throw new ServiceUnavailableException(
        `Configuração obrigatória ausente: ${key}`,
      );
    }

    return value;
  }

  private async readJson(response: Response): Promise<unknown> {
    try {
      return await response.json();
    } catch {
      throw new BadGatewayException('OpenAI retornou uma resposta inválida');
    }
  }

  private isNonNegativeInteger(value: unknown): value is number {
    return Number.isInteger(value) && Number(value) >= 0;
  }

  private isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
  }
}
