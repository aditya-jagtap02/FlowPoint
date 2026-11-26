import { env } from '../config/env.js';
import { AppError } from '../utils/AppError.js';
import { extractSafeErrorLog, sanitizeSensitiveText } from '../utils/sanitizeError.js';

export const notFoundHandler = (req, _res, next) => {
  next(new AppError(`Route not found: ${req.method} ${req.originalUrl}`, 404));
};

export const errorHandler = (err, req, res, _next) => {
  let statusCode = err.statusCode || 500;
  let message = err.message || 'Internal server error';

  if (err.type === 'entity.parse.failed') {
    statusCode = 400;
    message = 'Invalid JSON request payload';
  } else if (err.name === 'ValidationError') {
    statusCode = 400;
    message = Object.values(err.errors)
      .map((item) => item.message)
      .join(', ');
  } else if (err.name === 'CastError') {
    statusCode = 400;
    message = `Invalid value for ${err.path}`;
  } else if (err.code === 11000) {
    statusCode = 409;
    message = 'Duplicate resource value';
  }

  if (statusCode >= 500) {
    console.error('[error]', extractSafeErrorLog(err, req, statusCode));
  }

  const safeClientMessage = sanitizeSensitiveText(message);

  res.status(statusCode).json({
    success: false,
    message: statusCode >= 500 && env.IS_PRODUCTION ? 'Internal server error' : safeClientMessage,
    ...(statusCode < 500 && typeof err.code === 'string' && err.code ? { code: err.code } : {}),
    ...(env.IS_DEVELOPMENT && statusCode >= 500 ? { code: err.providerCode || err.code || err.name } : {}),
  });
};
