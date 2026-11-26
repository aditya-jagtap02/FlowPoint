import { env } from '../config/env.js';
import { AppError } from '../utils/AppError.js';

const extractOrigin = (urlValue) => {
  try {
    return new URL(urlValue).origin;
  } catch {
    return null;
  }
};

export const verifyCsrfProtection = (req, _res, next) => {
  const requestedWith = req.get('x-requested-with');
  if (requestedWith !== 'XMLHttpRequest') {
    return next(new AppError('CSRF verification failed: missing required header', 403));
  }

  const origin = req.get('origin');
  const referer = req.get('referer');

  if (origin) {
    if (!env.CORS_ORIGINS.includes(origin)) {
      return next(new AppError('CSRF verification failed: untrusted origin', 403));
    }
  } else if (referer) {
    const refererOrigin = extractOrigin(referer);
    if (!refererOrigin || !env.CORS_ORIGINS.includes(refererOrigin)) {
      return next(new AppError('CSRF verification failed: untrusted referer', 403));
    }
  }

  return next();
};
