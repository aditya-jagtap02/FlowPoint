import User from '../models/User.js';
import { verifyAccessToken } from '../services/auth/index.js';
import { AppError } from '../utils/AppError.js';

export const authenticateUser = async (req, _res, next) => {
  try {
    const authHeader = req.get('authorization') || '';
    const [scheme, token] = authHeader.split(' ');

    if (scheme !== 'Bearer' || !token) {
      throw new AppError('Authentication required', 401);
    }

    let payload;
    try {
      payload = verifyAccessToken(token);
    } catch (error) {
      if (error.name === 'TokenExpiredError') {
        throw new AppError('Access token has expired', 401);
      }
      throw new AppError('Invalid access token', 401);
    }

    const user = await User.findById(payload.sub);
    if (!user) {
      throw new AppError('Authenticated user account not found', 401);
    }

    if (!user.isActive) {
      throw new AppError('Account is disabled', 403);
    }

    req.user = user.toSafeObject();
    return next();
  } catch (error) {
    return next(error);
  }
};

export const authorizeRoles = (...allowedRoles) => (req, _res, next) => {
  if (!req.user) {
    return next(new AppError('Authentication required', 401));
  }

  if (!allowedRoles.includes(req.user.role)) {
    return next(new AppError('Insufficient permissions to access this resource', 403));
  }

  return next();
};
