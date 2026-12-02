import type {
  ConnectorHealth,
  LlmCompletionRequest,
  LlmCompletionResponse,
  LlmConnector,
} from './types.js';
import { connectorFetch, type ConnectorHttpOptions } from './http.js';
import { LocalLlmConnector } from './mock.js';

export const DEFAULT_ANTHROPIC_MODEL = 'claude-sonnet-5-5';

export class AnthropicLlmConnector implements LlmConnector {
  readonly id = 'anthropic';
  private readonly env: NodeJS.ProcessEnv;
  private readonly http: ConnectorHttpOptions;
  private readonly fallback = new LocalLlmConnector();

  constructor(env: NodeJS.ProcessEnv = process.env, http: ConnectorHttpOptions = {}) {
    this.env = env;
    this.http = http;
  }

  status(): ConnectorHealth {
    const required = ['WIS_ANTHROPIC_API_KEY'];
    const missing = required.filter((k) => !this.env[k]?.trim());
    return {
      id: this.id,
      kind: 'llm',
      mode: missing.length === 0 ? 'live' : 'unconfigured',
      requiredEnvVars: required,
      missingEnvVars: missing,
      message:
        missing.length === 0
          ? 'Anthropic Messages API configured via WIS_ANTHROPIC_API_KEY.'
          : 'Set WIS_ANTHROPIC_API_KEY for live completions; falling back to deterministic mock.',
    };
  }

  async complete(request: LlmCompletionRequest): Promise<LlmCompletionResponse> {
    if (this.status().mode !== 'live') {
      return this.fallback.complete(request);
    }

    const model = this.env.WIS_LLM_MODEL?.trim() || DEFAULT_ANTHROPIC_MODEL;
    const response = await connectorFetch(
      'Anthropic API',
      'https://api.anthropic.com/v1/messages',
      {
        method: 'POST',
        headers: {
          'x-api-key': this.env.WIS_ANTHROPIC_API_KEY!.trim(),
          'anthropic-version': '2023-06-01',
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          model,
          max_tokens: request.maxTokens ?? 1024,
          system: request.system,
          messages: [{ role: 'user', content: request.prompt }],
        }),
      },
      this.http
    );

    if (!response.ok) {
      throw new Error(`Anthropic API returned HTTP ${response.status}`);
    }

    const data = (await response.json()) as {
      content?: Array<{ type: string; text?: string }>;
      usage?: { input_tokens?: number; output_tokens?: number };
    };

    const text = (data.content ?? [])
      .filter((c) => c.type === 'text' && typeof c.text === 'string')
      .map((c) => c.text)
      .join('\n');

    return {
      provider: this.id,
      model,
      text,
      usage: {
        inputTokens: data.usage?.input_tokens,
        outputTokens: data.usage?.output_tokens,
      },
    };
  }
}
