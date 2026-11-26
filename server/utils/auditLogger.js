import { sanitizeSensitiveText } from '../utils/sanitizeError.js';

const SENSITIVE_FIELD_NAMES = new Set([
  'password',
  'token',
  'accesstoken',
  'refreshtoken',
  'authorization',
  'cookie',
  'cookies',
  'secret',
  'apikey',
]);

const sanitizeMetaValue = (value) => {
  if (value === null || value === undefined) {
    return value;
  }
  if (typeof value === 'string') {
    return sanitizeSensitiveText(value);
  }
  if (Array.isArray(value)) {
    return value.map(sanitizeMetaValue);
  }
  if (typeof value === 'object') {
    const clean = {};
    for (const [k, v] of Object.entries(value)) {
      if (SENSITIVE_FIELD_NAMES.has(k.toLowerCase())) {
        clean[k] = '[REDACTED]';
      } else {
        clean[k] = sanitizeMetaValue(v);
      }
    }
    return clean;
  }
  return value;
};

export const logAuditEvent = (event, meta = {}, level = 'info') => {
  if (process.env.NODE_ENV === 'test' && process.env.ENABLE_AUDIT_LOGS_IN_TEST !== 'true') {
    return;
  }

  const payload = {
    timestamp: new Date().toISOString(),
    component: 'audit-engine',
    event,
    ...sanitizeMetaValue(meta),
  };

  const serialized = JSON.stringify(payload);
  if (level === 'error') {
    console.error(serialized);
  } else if (level === 'warn') {
    console.warn(serialized);
  } else {
    console.info(serialized);
  }
};
