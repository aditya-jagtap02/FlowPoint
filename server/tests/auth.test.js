import assert from 'node:assert/strict';
import { after, before, beforeEach, describe, it } from 'node:test';
import jwt from 'jsonwebtoken';
import { MongoMemoryServer } from 'mongodb-memory-server';
import request from 'supertest';

process.env.NODE_ENV = 'test';
process.env.JWT_ACCESS_SECRET = 'test-access-secret-minimum-32-characters-001';
process.env.JWT_REFRESH_SECRET = 'test-refresh-secret-minimum-32-characters-002';
process.env.CLIENT_URL = 'http://localhost:5173';

const { default: app } = await import('../app.js');
const { connectDB, disconnectDB } = await import('../config/db.js');
const { env } = await import('../config/env.js');
const { default: User } = await import('../models/User.js');
const { default: RefreshToken } = await import('../models/RefreshToken.js');
const { default: PasswordResetToken } = await import('../models/PasswordResetToken.js');
const { generateOpaqueToken, hashToken } = await import('../utils/crypto.js');

const VALID_PASSWORD = 'Password123!';
const NEW_PASSWORD = 'NewPassword456!';

const extractCookie = (setCookieHeaders, cookieName) => {
  const match = (setCookieHeaders || []).find((entry) => entry.startsWith(`${cookieName}=`));
  if (!match) {
    return null;
  }
  return {
    raw: match,
    pair: match.split(';')[0],
  };
};

describe('FlowPilot Authentication & Authorization API', () => {
  let mongod;

  before(async () => {
    mongod = await MongoMemoryServer.create();
    await connectDB(mongod.getUri());
  });

  beforeEach(async () => {
    await Promise.all([
      User.deleteMany({}),
      RefreshToken.deleteMany({}),
      PasswordResetToken.deleteMany({}),
    ]);
  });

  after(async () => {
    await disconnectDB();
    if (mongod) {
      await mongod.stop();
    }
  });

  it('registers a new user, hashes password, ignores role escalation, and sets HttpOnly cookie', async () => {
    const res = await request(app)
      .post('/api/auth/register')
      .send({
        name: 'Alice Tester',
        email: '  Alice@Example.com ',
        password: VALID_PASSWORD,
        role: 'admin',
      });

    assert.equal(res.status, 201);
    assert.equal(res.body.success, true);
    assert.equal(res.body.user.email, 'alice@example.com');
    assert.equal(res.body.user.role, 'user');
    assert.equal(res.body.user.password, undefined);
    assert.ok(res.body.accessToken);

    const cookie = extractCookie(res.headers['set-cookie'], env.REFRESH_COOKIE_NAME);
    assert.ok(cookie, 'Refresh cookie should be set');
    assert.match(cookie.raw, /HttpOnly/i);
    assert.match(cookie.raw, /Path=\/api\/auth/i);

    const dbUser = await User.findOne({ email: 'alice@example.com' }).select('+password');
    assert.ok(dbUser);
    assert.notEqual(dbUser.password, VALID_PASSWORD);

    const tokenCount = await RefreshToken.countDocuments({ user: dbUser._id });
    assert.equal(tokenCount, 1);
  });

  it('rejects duplicate email registration with 409', async () => {
    await request(app).post('/api/auth/register').send({
      name: 'Alice Tester',
      email: 'alice@example.com',
      password: VALID_PASSWORD,
    });

    const dupRes = await request(app).post('/api/auth/register').send({
      name: 'Alice Clone',
      email: 'ALICE@example.com',
      password: VALID_PASSWORD,
    });

    assert.equal(dupRes.status, 409);
    assert.equal(dupRes.body.success, false);
  });

  it('rejects invalid login credentials with 401 and authenticates valid credentials', async () => {
    await request(app).post('/api/auth/register').send({
      name: 'Bob User',
      email: 'bob@example.com',
      password: VALID_PASSWORD,
    });

    const wrongPassRes = await request(app).post('/api/auth/login').send({
      email: 'bob@example.com',
      password: 'WrongPassword123',
    });
    assert.equal(wrongPassRes.status, 401);

    const unknownRes = await request(app).post('/api/auth/login').send({
      email: 'nobody@example.com',
      password: VALID_PASSWORD,
    });
    assert.equal(unknownRes.status, 401);

    const loginRes = await request(app).post('/api/auth/login').send({
      email: 'bob@example.com',
      password: VALID_PASSWORD,
    });
    assert.equal(loginRes.status, 200);
    assert.equal(loginRes.body.user.email, 'bob@example.com');
    assert.equal(loginRes.body.user.password, undefined);
    assert.ok(loginRes.body.accessToken);
  });

  it('enforces access token presence, signature validity, and expiration on /api/auth/me', async () => {
    const regRes = await request(app).post('/api/auth/register').send({
      name: 'Carol User',
      email: 'carol@example.com',
      password: VALID_PASSWORD,
    });
    const { user, accessToken } = regRes.body;

    const missingRes = await request(app).get('/api/auth/me');
    assert.equal(missingRes.status, 401);

    const invalidRes = await request(app)
      .get('/api/auth/me')
      .set('Authorization', 'Bearer invalid.jwt.token');
    assert.equal(invalidRes.status, 401);

    const expiredToken = jwt.sign(
      { sub: user.id, role: user.role },
      env.JWT_ACCESS_SECRET,
      { algorithm: 'HS256', expiresIn: -10 }
    );
    const expiredRes = await request(app)
      .get('/api/auth/me')
      .set('Authorization', `Bearer ${expiredToken}`);
    assert.equal(expiredRes.status, 401);

    const okRes = await request(app)
      .get('/api/auth/me')
      .set('Authorization', `Bearer ${accessToken}`);
    assert.equal(okRes.status, 200);
    assert.equal(okRes.body.user.email, 'carol@example.com');
  });

  it('rotates refresh tokens and revokes entire family when a rotated token is reused', async () => {
    const regRes = await request(app).post('/api/auth/register').send({
      name: 'Dave Rotator',
      email: 'dave@example.com',
      password: VALID_PASSWORD,
    });
    const cookie1 = extractCookie(regRes.headers['set-cookie'], env.REFRESH_COOKIE_NAME);

    // CSRF protection blocks missing X-Requested-With header.
    const csrfBlocked = await request(app)
      .post('/api/auth/refresh')
      .set('Cookie', cookie1.pair);
    assert.equal(csrfBlocked.status, 403);

    const refreshRes = await request(app)
      .post('/api/auth/refresh')
      .set('X-Requested-With', 'XMLHttpRequest')
      .set('Origin', 'http://localhost:5173')
      .set('Cookie', cookie1.pair);

    assert.equal(refreshRes.status, 200);
    assert.ok(refreshRes.body.accessToken);
    const cookie2 = extractCookie(refreshRes.headers['set-cookie'], env.REFRESH_COOKIE_NAME);
    assert.ok(cookie2);
    assert.notEqual(cookie2.pair, cookie1.pair);

    // Replay the already-rotated cookie1 -> triggers reuse detection & revokes the family.
    const reuseRes = await request(app)
      .post('/api/auth/refresh')
      .set('X-Requested-With', 'XMLHttpRequest')
      .set('Cookie', cookie1.pair);
    assert.equal(reuseRes.status, 401);
    assert.match(reuseRes.body.message, /reuse detected/i);

    // Now even the newer cookie2 from the same family must be rejected.
    const victimRes = await request(app)
      .post('/api/auth/refresh')
      .set('X-Requested-With', 'XMLHttpRequest')
      .set('Cookie', cookie2.pair);
    assert.equal(victimRes.status, 401);
  });

  it('revokes refresh token on logout and prevents subsequent reuse', async () => {
    const regRes = await request(app).post('/api/auth/register').send({
      name: 'Eve Logout',
      email: 'eve@example.com',
      password: VALID_PASSWORD,
    });
    const cookie = extractCookie(regRes.headers['set-cookie'], env.REFRESH_COOKIE_NAME);

    const logoutRes = await request(app)
      .post('/api/auth/logout')
      .set('X-Requested-With', 'XMLHttpRequest')
      .set('Cookie', cookie.pair);
    assert.equal(logoutRes.status, 200);

    const replayAfterLogout = await request(app)
      .post('/api/auth/refresh')
      .set('X-Requested-With', 'XMLHttpRequest')
      .set('Cookie', cookie.pair);
    assert.equal(replayAfterLogout.status, 401);
  });

  it('rejects expired refresh tokens independently of MongoDB TTL cleanup', async () => {
    const regRes = await request(app).post('/api/auth/register').send({
      name: 'Frank Expired',
      email: 'frank@example.com',
      password: VALID_PASSWORD,
    });
    const cookie = extractCookie(regRes.headers['set-cookie'], env.REFRESH_COOKIE_NAME);
    const rawToken = cookie.pair.split('=')[1];

    await RefreshToken.updateOne(
      { tokenHash: hashToken(rawToken) },
      { $set: { expiresAt: new Date(Date.now() - 60_000) } }
    );

    const res = await request(app)
      .post('/api/auth/refresh')
      .set('X-Requested-With', 'XMLHttpRequest')
      .set('Cookie', cookie.pair);
    assert.equal(res.status, 401);
  });

  it('enforces password reset expiration, single-use behavior, and refresh token revocation', async () => {
    const regRes = await request(app).post('/api/auth/register').send({
      name: 'Grace Reset',
      email: 'grace@example.com',
      password: VALID_PASSWORD,
    });
    const userId = regRes.body.user.id;
    const oldCookie = extractCookie(regRes.headers['set-cookie'], env.REFRESH_COOKIE_NAME);

    // Generic response for both existing and non-existing accounts.
    const forgotExisting = await request(app)
      .post('/api/auth/forgot-password')
      .send({ email: 'grace@example.com' });
    const forgotUnknown = await request(app)
      .post('/api/auth/forgot-password')
      .send({ email: 'unknown@example.com' });
    assert.equal(forgotExisting.status, 200);
    assert.equal(forgotUnknown.status, 200);
    assert.equal(forgotExisting.body.message, forgotUnknown.body.message);

    // Test expired reset token.
    const expiredRaw = generateOpaqueToken(32);
    await PasswordResetToken.create({
      user: userId,
      tokenHash: hashToken(expiredRaw),
      expiresAt: new Date(Date.now() - 10_000),
    });
    const expiredResetRes = await request(app)
      .post('/api/auth/reset-password')
      .send({ token: expiredRaw, password: NEW_PASSWORD });
    assert.equal(expiredResetRes.status, 400);

    // Test valid single-use reset token.
    const validRaw = generateOpaqueToken(32);
    await PasswordResetToken.create({
      user: userId,
      tokenHash: hashToken(validRaw),
      expiresAt: new Date(Date.now() + 15 * 60_000),
    });

    const resetRes = await request(app)
      .post('/api/auth/reset-password')
      .send({ token: validRaw, password: NEW_PASSWORD });
    assert.equal(resetRes.status, 200);

    // Reusing the same reset token must fail.
    const reuseResetRes = await request(app)
      .post('/api/auth/reset-password')
      .send({ token: validRaw, password: NEW_PASSWORD });
    assert.equal(reuseResetRes.status, 400);

    // Existing refresh session must be revoked after password reset.
    const refreshAfterReset = await request(app)
      .post('/api/auth/refresh')
      .set('X-Requested-With', 'XMLHttpRequest')
      .set('Cookie', oldCookie.pair);
    assert.equal(refreshAfterReset.status, 401);

    // Old password fails; new password succeeds.
    const oldLogin = await request(app)
      .post('/api/auth/login')
      .send({ email: 'grace@example.com', password: VALID_PASSWORD });
    assert.equal(oldLogin.status, 401);

    const newLogin = await request(app)
      .post('/api/auth/login')
      .send({ email: 'grace@example.com', password: NEW_PASSWORD });
    assert.equal(newLogin.status, 200);
  });

  it('enforces admin RBAC, prevents self-disabling, and blocks disabled users', async () => {
    const userReg = await request(app).post('/api/auth/register').send({
      name: 'Regular User',
      email: 'regular@example.com',
      password: VALID_PASSWORD,
    });
    const regularToken = userReg.body.accessToken;
    const regularId = userReg.body.user.id;
    const regularCookie = extractCookie(userReg.headers['set-cookie'], env.REFRESH_COOKIE_NAME);

    // Regular user cannot access admin routes.
    const userAdminRes = await request(app)
      .get('/api/admin/users')
      .set('Authorization', `Bearer ${regularToken}`);
    assert.equal(userAdminRes.status, 403);

    // Create seeded admin directly in test DB.
    const adminUser = await User.create({
      name: 'Admin User',
      email: 'admin@example.com',
      password: VALID_PASSWORD,
      role: 'admin',
      isActive: true,
      isEmailVerified: true,
    });
    const adminLogin = await request(app).post('/api/auth/login').send({
      email: 'admin@example.com',
      password: VALID_PASSWORD,
    });
    const adminToken = adminLogin.body.accessToken;

    // Admin lists users and inspects single user without password exposure.
    const listRes = await request(app)
      .get('/api/admin/users')
      .set('Authorization', `Bearer ${adminToken}`);
    assert.equal(listRes.status, 200);
    assert.equal(listRes.body.users.length, 2);
    assert.equal(listRes.body.users[0].password, undefined);

    const detailRes = await request(app)
      .get(`/api/admin/users/${regularId}`)
      .set('Authorization', `Bearer ${adminToken}`);
    assert.equal(detailRes.status, 200);
    assert.equal(detailRes.body.user.email, 'regular@example.com');
    assert.equal(detailRes.body.user.password, undefined);

    // Admin cannot disable own account.
    const selfDisableRes = await request(app)
      .patch(`/api/admin/users/${adminUser._id}/status`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ isActive: false });
    assert.equal(selfDisableRes.status, 400);

    // Admin disables regular user.
    const disableRes = await request(app)
      .patch(`/api/admin/users/${regularId}/status`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ isActive: false });
    assert.equal(disableRes.status, 200);
    assert.equal(disableRes.body.user.isActive, false);

    // Disabled user is blocked on /me, /refresh, and /login.
    const disabledMe = await request(app)
      .get('/api/auth/me')
      .set('Authorization', `Bearer ${regularToken}`);
    assert.equal(disabledMe.status, 403);

    const disabledRefresh = await request(app)
      .post('/api/auth/refresh')
      .set('X-Requested-With', 'XMLHttpRequest')
      .set('Cookie', regularCookie.pair);
    assert.equal(disabledRefresh.status, 401);

    const disabledLogin = await request(app).post('/api/auth/login').send({
      email: 'regular@example.com',
      password: VALID_PASSWORD,
    });
    assert.equal(disabledLogin.status, 403);
  });

  it('validates GET /api/admin/users query parameters strictly and resolves client IP cleanly behind a single reverse proxy hop', async () => {
    await User.create({
      name: 'Admin Validator',
      email: 'admin-val@example.com',
      password: VALID_PASSWORD,
      role: 'admin',
      isActive: true,
      isEmailVerified: true,
    });

    const userReg = await request(app).post('/api/auth/register').send({
      name: 'Alice Filtered',
      email: 'alice@example.com',
      password: VALID_PASSWORD,
    });
    const regularToken = userReg.body.accessToken;

    const adminLogin = await request(app).post('/api/auth/login').send({
      email: 'admin-val@example.com',
      password: VALID_PASSWORD,
    });
    const adminToken = adminLogin.body.accessToken;

    // Non-admin still rejected on valid or filtered queries
    const forbiddenRes = await request(app)
      .get('/api/admin/users?page=1&limit=10')
      .set('Authorization', `Bearer ${regularToken}`);
    assert.equal(forbiddenRes.status, 403);

    // Invalid pagination, limit, status, sortBy, sortOrder, and unknown params -> 400
    for (const badQuery of [
      '?page=0',
      '?limit=500',
      '?status=suspended',
      '?sortBy=password',
      '?sortOrder=sideways',
      '?unknownParam=1',
    ]) {
      const badRes = await request(app)
        .get(`/api/admin/users${badQuery}`)
        .set('Authorization', `Bearer ${adminToken}`);
      assert.equal(badRes.status, 400, `Expected 400 for query ${badQuery}`);
    }

    // Valid search + sort query works cleanly
    const searchRes = await request(app)
      .get('/api/admin/users?page=1&limit=10&search=Alice&status=active&sortBy=email&sortOrder=asc')
      .set('Authorization', `Bearer ${adminToken}`);
    assert.equal(searchRes.status, 200);
    assert.equal(searchRes.body.users.length, 1);
    assert.equal(searchRes.body.users[0].email, 'alice@example.com');

    // Verify trust proxy: 1 isolates rate-limit buckets per client IP forwarded by Render ingress
    assert.equal(app.get('trust proxy'), 1);
    const originalRateFlag = process.env.ENABLE_RATE_LIMIT_IN_TEST;
    process.env.ENABLE_RATE_LIMIT_IN_TEST = 'true';
    try {
      for (let i = 0; i < 5; i += 1) {
        const res = await request(app)
          .post('/api/auth/forgot-password')
          .set('X-Forwarded-For', '198.51.100.10')
          .send({ email: 'alice@example.com' });
        assert.equal(res.status, 200);
      }

      const blockedIp = await request(app)
        .post('/api/auth/forgot-password')
        .set('X-Forwarded-For', '198.51.100.10')
        .send({ email: 'alice@example.com' });
      assert.equal(blockedIp.status, 429);

      // Separate forwarded client IP has its own isolated limit bucket (and spoofed left-hand IP cannot bypass)
      const secondIp = await request(app)
        .post('/api/auth/forgot-password')
        .set('X-Forwarded-For', '203.0.113.99, 198.51.100.11')
        .send({ email: 'alice@example.com' });
      assert.equal(secondIp.status, 200);
    } finally {
      if (originalRateFlag === undefined) {
        delete process.env.ENABLE_RATE_LIMIT_IN_TEST;
      } else {
        process.env.ENABLE_RATE_LIMIT_IN_TEST = originalRateFlag;
      }
    }
  });
});
