import crypto from 'node:crypto';

export const createUniqueUser = (prefix = 'e2e-user') => {
  const suffix = crypto.randomBytes(4).toString('hex');
  return {
    name: `E2E ${prefix} ${suffix}`,
    email: `${prefix}.${suffix}@e2e.example`,
    // Generated at runtime per test run so no fixed credentials exist in source control.
    password: `Fp!${crypto.randomBytes(8).toString('hex')}9A`,
  };
};

export const createFixtureWebsiteUrl = (slug = 'site', path = '') => {
  const suffix = crypto.randomBytes(4).toString('hex');
  return `https://${slug}-${suffix}.e2e.example${path}`;
};
