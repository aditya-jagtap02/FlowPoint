import { env } from '../../config/env.js';
import PasswordResetToken from '../../models/PasswordResetToken.js';
import User from '../../models/User.js';
import { AppError } from '../../utils/AppError.js';
import { generateOpaqueToken, hashToken } from '../../utils/crypto.js';
import { revokeAllUserRefreshTokens } from './tokenService.js';

const GENERIC_RESET_RESPONSE =
  'If an active account with that email exists, password reset instructions have been issued.';

export const createPasswordResetToken = async (email) => {
  const normalizedEmail = email.toLowerCase().trim();
  const user = await User.findOne({ email: normalizedEmail });

  if (!user || !user.isActive) {
    return {
      delivered: false,
      message: GENERIC_RESET_RESPONSE,
    };
  }

  await PasswordResetToken.deleteMany({ user: user._id, usedAt: null });

  const rawToken = generateOpaqueToken(32);
  const tokenHash = hashToken(rawToken);
  const expiresAt = new Date(Date.now() + env.PASSWORD_RESET_TTL_MINUTES * 60 * 1000);

  await PasswordResetToken.create({
    user: user._id,
    tokenHash,
    expiresAt,
  });

  if (env.IS_DEVELOPMENT) {
    const resetUrl = `${env.CLIENT_URL}/reset-password?token=${rawToken}`;
    console.info(`[auth] [dev-only] Password reset URL for ${user.email}: ${resetUrl}`);
  }

  return {
    delivered: true,
    message: GENERIC_RESET_RESPONSE,
  };
};

export const resetPassword = async ({ token, password }) => {
  if (!token || typeof token !== 'string') {
    throw new AppError('Reset token is required', 400);
  }

  const tokenHash = hashToken(token);
  const now = new Date();

  // Atomically claim the reset token so concurrent requests cannot reuse it.
  const resetRecord = await PasswordResetToken.findOneAndUpdate(
    {
      tokenHash,
      usedAt: null,
      expiresAt: { $gt: now },
    },
    {
      $set: { usedAt: now },
    },
    { new: true }
  );

  if (!resetRecord) {
    throw new AppError('Password reset token is invalid or has expired', 400);
  }

  const user = await User.findById(resetRecord.user).select('+password');
  if (!user || !user.isActive) {
    throw new AppError('Account is unavailable for password reset', 400);
  }

  user.password = password;
  await user.save();

  await revokeAllUserRefreshTokens(user._id);

  return {
    message: 'Password has been reset successfully. Please sign in with your new password.',
  };
};
