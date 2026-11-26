import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

dotenv.config({ path: path.resolve(__dirname, '../.env') });

const VALID_NODE_ENVS = ['development', 'test', 'production'];
const VALID_SAMESITE = ['strict', 'lax', 'none'];
const VALID_BILLING_PROVIDERS = ['mock', 'razorpay'];
const VALID_AI_PROVIDERS = ['mock', 'openai'];
const VALID_AI_MODELS = ['gpt-4o-mini'];

export const validateAiConfig = ({
  aiProvider,
  aiModel = 'gpt-4o-mini',
  openaiApiKey = '',
  nodeEnv = 'development',
} = {}) => {
  const rawProvider = typeof aiProvider === 'string' ? aiProvider.trim().toLowerCase() : '';

  if (nodeEnv === 'production' && !rawProvider) {
    throw new Error(
      'Missing required AI_PROVIDER environment variable in production. Explicitly set AI_PROVIDER=openai or AI_PROVIDER=mock.'
    );
  }

  const normalizedProvider = rawProvider || 'mock';
  if (!VALID_AI_PROVIDERS.includes(normalizedProvider)) {
    throw new Error(
      `Invalid AI_PROVIDER "${normalizedProvider}". Expected one of: ${VALID_AI_PROVIDERS.join(', ')}.`
    );
  }

  const normalizedModel = (aiModel || 'gpt-4o-mini').trim();
  if (!VALID_AI_MODELS.includes(normalizedModel)) {
    throw new Error(
      `Invalid AI_MODEL "${normalizedModel}". Expected one of: ${VALID_AI_MODELS.join(', ')}.`
    );
  }

  if (normalizedProvider === 'openai' && !String(openaiApiKey || '').trim()) {
    throw new Error(
      'Missing required OPENAI_API_KEY environment variable when AI_PROVIDER=openai.'
    );
  }

  return {
    provider: normalizedProvider,
    model: normalizedModel,
  };
};

export const validateBillingConfig = ({
  billingProvider,
  nodeEnv,
  razorpayKeyId = '',
  razorpayKeySecret = '',
  razorpayWebhookSecret = '',
}) => {
  const rawProvider = typeof billingProvider === 'string' ? billingProvider.trim().toLowerCase() : '';
  if (nodeEnv === 'production' && !rawProvider) {
    throw new Error(
      'Missing required BILLING_PROVIDER environment variable in production. Explicitly set BILLING_PROVIDER=razorpay or BILLING_PROVIDER=mock.'
    );
  }

  const normalizedProvider = rawProvider || 'mock';
  if (!VALID_BILLING_PROVIDERS.includes(normalizedProvider)) {
    throw new Error(
      `Invalid BILLING_PROVIDER "${normalizedProvider}". Expected one of: ${VALID_BILLING_PROVIDERS.join(', ')}.`
    );
  }

  if (normalizedProvider === 'razorpay') {
    const missing = [];
    if (!razorpayKeyId.trim()) missing.push('RAZORPAY_KEY_ID');
    if (!razorpayKeySecret.trim()) missing.push('RAZORPAY_KEY_SECRET');
    if (!razorpayWebhookSecret.trim()) missing.push('RAZORPAY_WEBHOOK_SECRET');

    if (missing.length > 0) {
      throw new Error(
        `Missing required Razorpay environment variables when BILLING_PROVIDER=razorpay: ${missing.join(', ')}.`
      );
    }

    if (nodeEnv !== 'production' && razorpayKeyId.trim().startsWith('rzp_live_')) {
      throw new Error('Live Razorpay credentials are not permitted outside production.');
    }
  }

  return normalizedProvider;
};

const rawNodeEnv = process.env.NODE_ENV || 'development';
if (!VALID_NODE_ENVS.includes(rawNodeEnv)) {
  throw new Error(
    `Invalid NODE_ENV "${rawNodeEnv}". Expected one of: ${VALID_NODE_ENVS.join(', ')}.`
  );
}

const rawPort = process.env.PORT || '5000';
const parsedPort = Number(rawPort);
if (!Number.isInteger(parsedPort) || parsedPort < 1 || parsedPort > 65535) {
  throw new Error(`Invalid PORT "${rawPort}". Expected an integer between 1 and 65535.`);
}

const rawSameSite = (process.env.COOKIE_SAMESITE || 'lax').toLowerCase();
if (!VALID_SAMESITE.includes(rawSameSite)) {
  throw new Error(
    `Invalid COOKIE_SAMESITE "${rawSameSite}". Expected one of: ${VALID_SAMESITE.join(', ')}.`
  );
}

const isMissing = (key) => {
  const value = process.env[key];
  return typeof value !== 'string' || value.trim() === '';
};

const requiredVars =
  rawNodeEnv === 'test'
    ? ['JWT_ACCESS_SECRET', 'JWT_REFRESH_SECRET']
    : ['MONGODB_URI', 'JWT_ACCESS_SECRET', 'JWT_REFRESH_SECRET'];

if (rawNodeEnv === 'production') {
  requiredVars.push('PORT', 'CLIENT_URL', 'NODE_ENV');
}

const missingVars = [...new Set(requiredVars)].filter(isMissing);
if (missingVars.length > 0) {
  throw new Error(`Missing required environment variables: ${missingVars.join(', ')}`);
}

const accessSecret = process.env.JWT_ACCESS_SECRET.trim();
const refreshSecret = process.env.JWT_REFRESH_SECRET.trim();

if (accessSecret.length < 32 || refreshSecret.length < 32) {
  throw new Error('JWT_ACCESS_SECRET and JWT_REFRESH_SECRET must each be at least 32 characters.');
}

if (accessSecret === refreshSecret) {
  throw new Error('JWT_ACCESS_SECRET and JWT_REFRESH_SECRET must be distinct values.');
}

const razorpayKeyId = process.env.RAZORPAY_KEY_ID?.trim() || '';
const razorpayKeySecret = process.env.RAZORPAY_KEY_SECRET?.trim() || '';
const razorpayWebhookSecret = process.env.RAZORPAY_WEBHOOK_SECRET?.trim() || '';

const validatedBillingProvider = validateBillingConfig({
  billingProvider: process.env.BILLING_PROVIDER,
  nodeEnv: rawNodeEnv,
  razorpayKeyId,
  razorpayKeySecret,
  razorpayWebhookSecret,
});

const openaiApiKey = process.env.OPENAI_API_KEY?.trim() || '';
const validatedAiConfig = validateAiConfig({
  aiProvider: rawNodeEnv === 'test' && !process.env.AI_PROVIDER ? 'mock' : process.env.AI_PROVIDER,
  aiModel: process.env.AI_MODEL,
  openaiApiKey,
  nodeEnv: rawNodeEnv,
});

const parseCorsOrigins = (value) => {
  if (!value) {
    return ['http://localhost:5173'];
  }
  return value
    .split(',')
    .map((origin) => origin.trim().replace(/\/+$/, ''))
    .filter(Boolean);
};

export const env = Object.freeze({
  NODE_ENV: rawNodeEnv,
  IS_PRODUCTION: rawNodeEnv === 'production',
  IS_DEVELOPMENT: rawNodeEnv === 'development',
  IS_TEST: rawNodeEnv === 'test',
  PORT: parsedPort,
  MONGODB_URI: process.env.MONGODB_URI?.trim() || '',
  CLIENT_URL: process.env.CLIENT_URL?.trim() || 'http://localhost:5173',
  CORS_ORIGINS: parseCorsOrigins(process.env.CLIENT_URL),
  JWT_ACCESS_SECRET: accessSecret,
  JWT_REFRESH_SECRET: refreshSecret,
  ACCESS_TOKEN_TTL: process.env.ACCESS_TOKEN_TTL?.trim() || '15m',
  REFRESH_TOKEN_TTL_DAYS: Number(process.env.REFRESH_TOKEN_TTL_DAYS || 7),
  PASSWORD_RESET_TTL_MINUTES: Number(process.env.PASSWORD_RESET_TTL_MINUTES || 15),
  REFRESH_COOKIE_NAME: 'flowpilot_refresh_token',
  COOKIE_SAMESITE: rawSameSite,
  BILLING_PROVIDER: validatedBillingProvider,
  RAZORPAY_KEY_ID: razorpayKeyId,
  RAZORPAY_KEY_SECRET: razorpayKeySecret,
  RAZORPAY_WEBHOOK_SECRET: razorpayWebhookSecret,
  AI_PROVIDER: validatedAiConfig.provider,
  AI_MODEL: validatedAiConfig.model,
  OPENAI_API_KEY: openaiApiKey,
});
