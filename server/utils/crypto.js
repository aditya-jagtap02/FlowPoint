import crypto from 'node:crypto';

export const hashToken = (rawToken) => {
  if (!rawToken || typeof rawToken !== 'string') {
    throw new Error('Token value is required for hashing');
  }
  return crypto.createHash('sha256').update(rawToken).digest('hex');
};

export const generateOpaqueToken = (byteLength = 32) =>
  crypto.randomBytes(byteLength).toString('hex');

export const generateFamilyId = () => crypto.randomUUID();
