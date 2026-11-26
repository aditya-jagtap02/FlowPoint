import OpenAI from 'openai';
import { env } from '../../../config/env.js';
import { AppError } from '../../../utils/AppError.js';
import { sanitizeSensitiveText } from '../../../utils/sanitizeError.js';
import { AiProvider } from '../AiProvider.js';

const DEFAULT_MODEL = 'gpt-4o-mini';
const DEFAULT_TIMEOUT_MS = 20_000;
const DEFAULT_MAX_OUTPUT_TOKENS = 2_000;

const createCodedError = (message, statusCode, code) => {
  const err = new AppError(sanitizeSensitiveText(message), statusCode);
  err.code = code;
  return err;
};

const normalizeTokenCount = (value) =>
  typeof value === 'number' && Number.isFinite(value) && value >= 0 ? Math.trunc(value) : 0;

export const normalizeOpenAiTokenUsage = (usage) => {
  const promptTokens = normalizeTokenCount(usage?.prompt_tokens ?? usage?.input_tokens);
  const completionTokens = normalizeTokenCount(usage?.completion_tokens ?? usage?.output_tokens);
  const totalTokens = normalizeTokenCount(
    usage?.total_tokens ?? promptTokens + completionTokens
  );

  return {
    promptTokens,
    completionTokens,
    totalTokens,
  };
};

const buildBoundedSignal = (timeoutMs, externalSignal) => {
  const timeoutSignal = AbortSignal.timeout(timeoutMs);
  if (!externalSignal) {
    return timeoutSignal;
  }
  if (typeof AbortSignal.any === 'function') {
    return AbortSignal.any([externalSignal, timeoutSignal]);
  }
  return externalSignal;
};

const mapProviderError = (error) => {
  if (error instanceof AppError) {
    return error;
  }
  if (error instanceof OpenAI.AuthenticationError || error?.status === 401 || error?.status === 403) {
    return createCodedError(
      'AI provider authentication failed. Verify server AI configuration.',
      502,
      'AI_AUTH_ERROR'
    );
  }
  if (error instanceof OpenAI.RateLimitError || error?.status === 429) {
    return createCodedError(
      'AI provider rate limit exceeded. Please retry shortly.',
      503,
      'AI_RATE_LIMITED'
    );
  }
  if (
    error instanceof OpenAI.APIConnectionTimeoutError ||
    error instanceof OpenAI.APIUserAbortError ||
    error?.name === 'TimeoutError' ||
    error?.name === 'AbortError'
  ) {
    return createCodedError('AI recommendation request timed out.', 504, 'AI_TIMEOUT');
  }
  if (error instanceof OpenAI.APIConnectionError) {
    return createCodedError('AI provider is currently unavailable.', 503, 'AI_PROVIDER_UNAVAILABLE');
  }

  return createCodedError(
    `AI recommendation generation failed: ${sanitizeSensitiveText(error?.message || 'provider error')}`,
    502,
    'AI_PROVIDER_ERROR'
  );
};

export class OpenAiProvider extends AiProvider {
  constructor({
    apiKey = env.OPENAI_API_KEY,
    model = env.AI_MODEL || DEFAULT_MODEL,
    timeoutMs = DEFAULT_TIMEOUT_MS,
    maxOutputTokens = DEFAULT_MAX_OUTPUT_TOKENS,
    client = null,
  } = {}) {
    super('openai');

    const normalizedKey = typeof apiKey === 'string' ? apiKey.trim() : '';
    if (!normalizedKey) {
      throw createCodedError(
        'OpenAI API key is missing. Configure OPENAI_API_KEY or switch AI_PROVIDER=mock.',
        500,
        'AI_CONFIGURATION_ERROR'
      );
    }

    const normalizedModel = typeof model === 'string' ? model.trim() : '';
    if (!normalizedModel) {
      throw createCodedError('AI model configuration is required.', 500, 'AI_CONFIGURATION_ERROR');
    }

    this.model = normalizedModel;
    this.timeoutMs = timeoutMs;
    this.maxOutputTokens = maxOutputTokens;
    this.client =
      client ||
      new OpenAI({
        apiKey: normalizedKey,
        timeout: timeoutMs,
        maxRetries: 1,
      });
  }

  async generateRecommendations({
    systemPrompt,
    userPrompt,
    jsonSchema,
    schemaName = 'audit_recommendations',
    signal = null,
  } = {}) {
    if (!systemPrompt || typeof systemPrompt !== 'string') {
      throw createCodedError('systemPrompt is required for AI generation.', 400, 'AI_INVALID_INPUT');
    }
    if (!userPrompt || typeof userPrompt !== 'string') {
      throw createCodedError('userPrompt is required for AI generation.', 400, 'AI_INVALID_INPUT');
    }
    if (!jsonSchema || typeof jsonSchema !== 'object' || Array.isArray(jsonSchema)) {
      throw createCodedError('A JSON Schema object is required for structured AI output.', 400, 'AI_INVALID_INPUT');
    }

    const requestSignal = buildBoundedSignal(this.timeoutMs, signal);

    if (requestSignal.aborted) {
      throw createCodedError('AI recommendation request timed out or was cancelled.', 504, 'AI_TIMEOUT');
    }

    let abortListener;
    const abortPromise = new Promise((_, reject) => {
      abortListener = () =>
        reject(
          createCodedError(
            'AI recommendation request timed out or was cancelled.',
            504,
            'AI_TIMEOUT'
          )
        );
      requestSignal.addEventListener('abort', abortListener, { once: true });
    });

    let completion;
    try {
      completion = await Promise.race([
        this.client.chat.completions.create(
          {
            model: this.model,
            messages: [
              { role: 'system', content: systemPrompt },
              { role: 'user', content: userPrompt },
            ],
            max_completion_tokens: this.maxOutputTokens,
            response_format: {
              type: 'json_schema',
              json_schema: {
                name: schemaName,
                strict: true,
                schema: jsonSchema,
              },
            },
          },
          {
            timeout: this.timeoutMs,
            signal: requestSignal,
          }
        ),
        abortPromise,
      ]);
    } catch (error) {
      throw mapProviderError(error);
    } finally {
      if (abortListener) {
        requestSignal.removeEventListener('abort', abortListener);
      }
    }

    const choice = completion?.choices?.[0];
    const message = choice?.message;
    if (!message) {
      throw createCodedError('AI provider returned an empty response.', 502, 'AI_MALFORMED_RESPONSE');
    }

    if (message.refusal) {
      throw createCodedError(
        'AI provider declined to generate recommendations for the supplied payload.',
        502,
        'AI_REFUSAL'
      );
    }

    if (typeof message.content !== 'string' || !message.content.trim()) {
      throw createCodedError(
        'AI provider response did not contain JSON content.',
        502,
        'AI_MALFORMED_RESPONSE'
      );
    }

    let parsedOutput;
    try {
      parsedOutput = JSON.parse(message.content);
    } catch {
      throw createCodedError(
        'AI provider returned malformed JSON output.',
        502,
        'AI_MALFORMED_RESPONSE'
      );
    }

    if (
      !parsedOutput ||
      typeof parsedOutput !== 'object' ||
      Array.isArray(parsedOutput) ||
      typeof parsedOutput.overallSummary !== 'string' ||
      !Array.isArray(parsedOutput.items)
    ) {
      throw createCodedError(
        'AI provider output failed normalized structure validation.',
        502,
        'AI_MALFORMED_RESPONSE'
      );
    }

    return {
      provider: this.providerName,
      model: completion?.model || this.model,
      output: parsedOutput,
      tokenUsage: normalizeOpenAiTokenUsage(completion?.usage),
    };
  }
}
