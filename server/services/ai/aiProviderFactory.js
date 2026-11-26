import { env } from '../../config/env.js';
import { AppError } from '../../utils/AppError.js';
import { MockAiProvider } from './providers/MockAiProvider.js';
import { OpenAiProvider } from './providers/OpenAiProvider.js';

let cachedProvider = null;

export const createAiProvider = ({
  provider = env.AI_PROVIDER,
  model = env.AI_MODEL,
  apiKey = env.OPENAI_API_KEY,
  nodeEnv = env.NODE_ENV,
  timeoutMs,
  maxOutputTokens,
  client,
} = {}) => {
  const rawNormalized = typeof provider === 'string' ? provider.trim().toLowerCase() : '';

  if (nodeEnv === 'production' && !rawNormalized) {
    const err = new AppError('AI_PROVIDER must be explicitly configured in production.', 500);
    err.code = 'AI_CONFIGURATION_ERROR';
    throw err;
  }

  const normalized = rawNormalized || (nodeEnv === 'test' ? 'mock' : '');

  if (normalized === 'mock') {
    return new MockAiProvider({
      model: model ? `${model}-mock` : undefined,
    });
  }

  if (normalized === 'openai') {
    return new OpenAiProvider({
      apiKey,
      model,
      timeoutMs,
      maxOutputTokens,
      client,
    });
  }

  const err = new AppError(`Unsupported AI provider "${provider || ''}"`, 500);
  err.code = 'AI_UNSUPPORTED_PROVIDER';
  throw err;
};

export const getAiProvider = () => {
  if (cachedProvider) {
    return cachedProvider;
  }

  cachedProvider = createAiProvider();
  return cachedProvider;
};

export const resetAiProviderCache = () => {
  cachedProvider = null;
};
