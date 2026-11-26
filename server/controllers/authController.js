import { env } from '../config/env.js';
import {
  createPasswordResetToken,
  getCurrentUser,
  loginUser,
  registerUser,
  resetPassword,
  revokeRefreshToken,
  rotateRefreshToken,
} from '../services/auth/index.js';

const MS_PER_DAY = 24 * 60 * 60 * 1000;

const getRefreshCookieOptions = () => ({
  httpOnly: true,
  secure: env.IS_PRODUCTION,
  sameSite: env.COOKIE_SAMESITE,
  path: '/api/auth',
  maxAge: env.REFRESH_TOKEN_TTL_DAYS * MS_PER_DAY,
});

const getClearRefreshCookieOptions = () => ({
  httpOnly: true,
  secure: env.IS_PRODUCTION,
  sameSite: env.COOKIE_SAMESITE,
  path: '/api/auth',
});

export const register = async (req, res, next) => {
  try {
    const { user, accessToken, refreshToken } = await registerUser(req.body);
    res.cookie(env.REFRESH_COOKIE_NAME, refreshToken, getRefreshCookieOptions());

    res.status(201).json({
      success: true,
      user,
      accessToken,
    });
  } catch (error) {
    next(error);
  }
};

export const login = async (req, res, next) => {
  try {
    const { user, accessToken, refreshToken } = await loginUser(req.body);
    res.cookie(env.REFRESH_COOKIE_NAME, refreshToken, getRefreshCookieOptions());

    res.status(200).json({
      success: true,
      user,
      accessToken,
    });
  } catch (error) {
    next(error);
  }
};

export const refresh = async (req, res, next) => {
  try {
    const incomingToken = req.cookies?.[env.REFRESH_COOKIE_NAME];
    const { user, accessToken, refreshToken } = await rotateRefreshToken(incomingToken);

    res.cookie(env.REFRESH_COOKIE_NAME, refreshToken, getRefreshCookieOptions());

    res.status(200).json({
      success: true,
      user,
      accessToken,
    });
  } catch (error) {
    res.clearCookie(env.REFRESH_COOKIE_NAME, getClearRefreshCookieOptions());
    next(error);
  }
};

export const logout = async (req, res, next) => {
  try {
    const incomingToken = req.cookies?.[env.REFRESH_COOKIE_NAME];
    await revokeRefreshToken(incomingToken);
    res.clearCookie(env.REFRESH_COOKIE_NAME, getClearRefreshCookieOptions());

    res.status(200).json({
      success: true,
      message: 'Logged out successfully',
    });
  } catch (error) {
    next(error);
  }
};

export const forgotPassword = async (req, res, next) => {
  try {
    const result = await createPasswordResetToken(req.body.email);

    res.status(200).json({
      success: true,
      message: result.message,
    });
  } catch (error) {
    next(error);
  }
};

export const handleResetPassword = async (req, res, next) => {
  try {
    const result = await resetPassword(req.body);
    res.clearCookie(env.REFRESH_COOKIE_NAME, getClearRefreshCookieOptions());

    res.status(200).json({
      success: true,
      message: result.message,
    });
  } catch (error) {
    next(error);
  }
};

export const getMe = async (req, res, next) => {
  try {
    const user = await getCurrentUser(req.user.id);
    res.status(200).json({
      success: true,
      user,
    });
  } catch (error) {
    next(error);
  }
};
