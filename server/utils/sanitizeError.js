const SENSITIVE_PATTERNS = [
  [/rzp_(?:live|test)_[A-Za-z0-9]+/gi, 'rzp_***'],
  [/Bearer\s+\S+/gi, 'Bearer ***'],
  [/Basic\s+\S+/gi, 'Basic ***'],
  [/\bsk-(?:proj-|svcacct-|ant-)?[A-Za-z0-9_-]{12,}/gi, 'sk-***'],
  [/(mongodb(?:\+srv)?:\/\/)([^:@\s]+):([^@\s]+)@/gi, '$1***:***@'],
];

export const sanitizeSensitiveText = (input = '') => {
  let output = String(input);
  for (const [pattern, replacement] of SENSITIVE_PATTERNS) {
    output = output.replace(pattern, replacement);
  }
  return output;
};

export const extractSafeErrorLog = (err, req, statusCode) => ({
  statusCode,
  message: sanitizeSensitiveText(err?.message || 'Internal server error'),
  code: err?.providerCode || err?.code || err?.name || 'Error',
  correlationId: req?.get?.('x-request-id') || null,
});
