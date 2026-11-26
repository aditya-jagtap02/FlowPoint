import jwt from 'jsonwebtoken';
import { env } from '../../config/env.js';
import RefreshToken from '../../models/RefreshToken.js';
import User from '../../models/User.js';
import { AppError } from '../../utils/AppError.js';
import { generateFamilyId, generateOpaqueToken, hashToken } from '../../utils/crypto.js';

const MS_PER_DAY = 24 * 60 * 60 * 1000;

export const generateAccessToken = (user) => {
  const userId = user.id || user._id?.toString();
  return jwt.sign(
    {
      sub: userId,
      role: user.role,
    },
    env.JWT_ACCESS_SECRET,
    {
      algorithm: 'HS256',
      expiresIn: env.ACCESS_TOKEN_TTL,
    }
  );
};

export const verifyAccessToken = (token) =>
  jwt.verify(token, env.JWT_ACCESS_SECRET, {
    algorithms: ['HS256'],
  });

export const revokeTokenFamily = async (familyId) => {
  if (!familyId) {
    return;
  }
  await RefreshToken.updateMany(
    { familyId, revokedAt: null },
    { $set: { revokedAt: new Date() } }
  );
};

export const revokeAllUserRefreshTokens = async (userId) => {
  if (!userId) {
    return;
  }
  await RefreshToken.updateMany(
    { user: userId, revokedAt: null },
    { $set: { revokedAt: new Date() } }
  );
};

export const generateRefreshToken = async (user, familyId = generateFamilyId()) => {
  const userId = user.id || user._id?.toString();
  const expiresAt = new Date(Date.now() + env.REFRESH_TOKEN_TTL_DAYS * MS_PER_DAY);

  const rawRefreshToken = jwt.sign(
    {
      sub: userId,
      familyId,
      jti: generateOpaqueToken(16),
    },
    env.JWT_REFRESH_SECRET,
    {
      algorithm: 'HS256',
      expiresIn: `${env.REFRESH_TOKEN_TTL_DAYS}d`,
    }
  );

  const tokenHash = hashToken(rawRefreshToken);

  await RefreshToken.create({
    user: userId,
    tokenHash,
    familyId,
    expiresAt,
  });

  return {
    refreshToken: rawRefreshToken,
    tokenHash,
    familyId,
    expiresAt,
  };
};

export const rotateRefreshToken = async (rawRefreshToken) => {
  if (!rawRefreshToken || typeof rawRefreshToken !== 'string') {
    throw new AppError('Refresh token is missing', 401);
  }

  try {
    jwt.verify(rawRefreshToken, env.JWT_REFRESH_SECRET, {
      algorithms: ['HS256'],
    });
  } catch {
    throw new AppError('Invalid or expired refresh token', 401);
  }

  const tokenHash = hashToken(rawRefreshToken);
  const storedToken = await RefreshToken.findOne({ tokenHash });

  if (!storedToken) {
    throw new AppError('Refresh token is not recognized', 401);
  }

  // Reuse detection: any already-revoked or replaced token invalidates the entire family.
  if (storedToken.revokedAt !== null || storedToken.replacedByTokenHash !== null) {
    await revokeTokenFamily(storedToken.familyId);
    console.warn(`[security] Refresh token reuse detected for family ${storedToken.familyId}`);
    throw new AppError('Refresh token reuse detected. Session has been revoked.', 401);
  }

  // Enforce expiration independently of MongoDB TTL background deletion.
  if (storedToken.expiresAt <= new Date()) {
    storedToken.revokedAt = new Date();
    await storedToken.save();
    throw new AppError('Refresh token has expired', 401);
  }

  const user = await User.findById(storedToken.user);
  if (!user) {
    await revokeTokenFamily(storedToken.familyId);
    throw new AppError('User account no longer exists', 401);
  }

  if (!user.isActive) {
    await revokeTokenFamily(storedToken.familyId);
    throw new AppError('Account is disabled', 403);
  }

  const nextToken = await generateRefreshToken(user, storedToken.familyId);

  const claimed = await RefreshToken.findOneAndUpdate(
    {
      _id: storedToken._id,
      revokedAt: null,
      replacedByTokenHash: null,
    },
    {
      $set: {
        revokedAt: new Date(),
        replacedByTokenHash: nextToken.tokenHash,
      },
    },
    { new: true }
  );

  if (!claimed) {
    await revokeTokenFamily(storedToken.familyId);
    throw new AppError('Refresh token reuse detected. Session has been revoked.', 401);
  }

  const accessToken = generateAccessToken(user);

  return {
    user: user.toSafeObject(),
    accessToken,
    refreshToken: nextToken.refreshToken,
  };
};

export const revokeRefreshToken = async (rawRefreshToken) => {
  if (!rawRefreshToken || typeof rawRefreshToken !== 'string') {
    return;
  }
  const tokenHash = hashToken(rawRefreshToken);
  await RefreshToken.updateOne(
    { tokenHash, revokedAt: null },
    { $set: { revokedAt: new Date() } }
  );
};
