import rateLimit, { ipKeyGenerator } from 'express-rate-limit';
import { env } from '../config/env.js';

const shouldSkipRateLimit = () => env.IS_TEST && process.env.ENABLE_RATE_LIMIT_IN_TEST !== 'true';

const userAwareKeyGenerator = (req) =>
  req.user?.id ? `user:${req.user.id}` : ipKeyGenerator(req.ip);

const createLimiter = ({ windowMs, max, message, keyGenerator }) =>
  rateLimit({
    windowMs,
    max,
    standardHeaders: true,
    legacyHeaders: false,
    skip: shouldSkipRateLimit,
    ...(keyGenerator ? { keyGenerator } : {}),
    handler: (_req, res) => {
      res.status(429).json({
        success: false,
        message,
      });
    },
  });

export const loginLimiter = createLimiter({
  windowMs: 15 * 60 * 1000,
  max: 10,
  message: 'Too many login attempts. Please try again later.',
});

export const registerLimiter = createLimiter({
  windowMs: 15 * 60 * 1000,
  max: 5,
  message: 'Too many registration attempts. Please try again later.',
});

export const forgotPasswordLimiter = createLimiter({
  windowMs: 15 * 60 * 1000,
  max: 5,
  message: 'Too many password reset requests. Please try again later.',
});

export const refreshLimiter = createLimiter({
  windowMs: 15 * 60 * 1000,
  max: 30,
  message: 'Too many session refresh requests. Please try again later.',
});

export const billingCheckoutLimiter = createLimiter({
  windowMs: 15 * 60 * 1000,
  max: 10,
  keyGenerator: userAwareKeyGenerator,
  message: 'Too many checkout requests. Please try again later.',
});

export const billingVerifyLimiter = createLimiter({
  windowMs: 15 * 60 * 1000,
  max: 20,
  keyGenerator: userAwareKeyGenerator,
  message: 'Too many payment verification attempts. Please try again later.',
});

export const billingPlanChangeLimiter = createLimiter({
  windowMs: 15 * 60 * 1000,
  max: 10,
  keyGenerator: userAwareKeyGenerator,
  message: 'Too many plan change requests. Please try again later.',
});

export const billingCancelLimiter = createLimiter({
  windowMs: 15 * 60 * 1000,
  max: 10,
  keyGenerator: userAwareKeyGenerator,
  message: 'Too many cancellation requests. Please try again later.',
});

export const manualAuditTriggerLimiter = createLimiter({
  windowMs: 15 * 60 * 1000,
  max: 15,
  keyGenerator: userAwareKeyGenerator,
  message: 'Too many manual audit requests. Please try again later.',
});

export const aiRecommendationGenerateLimiter = createLimiter({
  windowMs: 15 * 60 * 1000,
  max: 15,
  keyGenerator: userAwareKeyGenerator,
  message: 'Too many AI recommendation requests. Please try again later.',
});
