import { AppError } from '../utils/AppError.js';

const formatZodError = (error) => {
  const details = error.issues.map((issue) => ({
    field: issue.path.join('.') || 'body',
    message: issue.message,
  }));

  const primaryMessage = details[0]?.message || 'Validation failed';
  return { primaryMessage, details };
};

export const validateBody = (schema) => (req, _res, next) => {
  const result = schema.safeParse(req.body);
  if (!result.success) {
    const { primaryMessage, details } = formatZodError(result.error);
    const err = new AppError(primaryMessage, 400);
    err.details = details;
    return next(err);
  }
  req.body = result.data;
  return next();
};

export const validateParams = (schema) => (req, _res, next) => {
  const result = schema.safeParse(req.params);
  if (!result.success) {
    const { primaryMessage, details } = formatZodError(result.error);
    const err = new AppError(primaryMessage, 400);
    err.details = details;
    return next(err);
  }
  req.params = result.data;
  return next();
};

export const validateQuery = (schema) => (req, _res, next) => {
  const result = schema.safeParse(req.query);
  if (!result.success) {
    const { primaryMessage, details } = formatZodError(result.error);
    const err = new AppError(primaryMessage, 400);
    err.details = details;
    return next(err);
  }
  req.validatedQuery = result.data;
  return next();
};
