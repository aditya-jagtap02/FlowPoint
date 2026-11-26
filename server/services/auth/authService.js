import User from '../../models/User.js';
import { AppError } from '../../utils/AppError.js';
import { ensureFreeSubscription } from '../billing/SubscriptionService.js';
import { generateAccessToken, generateRefreshToken } from './tokenService.js';

export const registerUser = async ({ name, email, password }) => {
  const normalizedEmail = email.toLowerCase().trim();
  const existingUser = await User.findOne({ email: normalizedEmail });

  if (existingUser) {
    throw new AppError('An account with this email already exists', 409);
  }

  // Public registration always assigns the lowest-privilege 'user' role.
  const user = await User.create({
    name: name.trim(),
    email: normalizedEmail,
    password,
    role: 'user',
  });

  await ensureFreeSubscription(user._id);

  const accessToken = generateAccessToken(user);
  const { refreshToken } = await generateRefreshToken(user);

  return {
    user: user.toSafeObject(),
    accessToken,
    refreshToken,
  };
};

export const loginUser = async ({ email, password }) => {
  const normalizedEmail = email.toLowerCase().trim();
  const user = await User.findOne({ email: normalizedEmail }).select('+password');

  if (!user) {
    throw new AppError('Invalid email or password', 401);
  }

  const isPasswordValid = await user.comparePassword(password);
  if (!isPasswordValid) {
    throw new AppError('Invalid email or password', 401);
  }

  if (!user.isActive) {
    throw new AppError('Account is disabled. Please contact an administrator.', 403);
  }

  const accessToken = generateAccessToken(user);
  const { refreshToken } = await generateRefreshToken(user);

  return {
    user: user.toSafeObject(),
    accessToken,
    refreshToken,
  };
};

export const getCurrentUser = async (userId) => {
  const user = await User.findById(userId);
  if (!user) {
    throw new AppError('User not found', 404);
  }
  return user.toSafeObject();
};
