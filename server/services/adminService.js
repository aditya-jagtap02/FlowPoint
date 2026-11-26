import User from '../models/User.js';
import Website from '../models/Website.js';
import { AppError } from '../utils/AppError.js';
import { revokeAllUserRefreshTokens } from './auth/tokenService.js';

const ALLOWED_SORT_FIELDS = new Set(['createdAt', 'updatedAt', 'name', 'email', 'role']);
const escapeRegex = (value) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

export const listUsers = async ({
  page = 1,
  limit = 20,
  search,
  status,
  sortBy = 'createdAt',
  sortOrder = 'desc',
} = {}) => {
  const safePage = Math.max(1, Number(page) || 1);
  const safeLimit = Math.min(100, Math.max(1, Number(limit) || 20));
  const skip = (safePage - 1) * safeLimit;
  const safeSortField = ALLOWED_SORT_FIELDS.has(sortBy) ? sortBy : 'createdAt';
  const safeSortDirection = sortOrder === 'asc' ? 1 : -1;

  const filter = {};
  if (status === 'active') {
    filter.isActive = true;
  } else if (status === 'disabled') {
    filter.isActive = false;
  }

  if (typeof search === 'string' && search.trim()) {
    const escapedSearch = escapeRegex(search.trim());
    filter.$or = [
      { name: { $regex: escapedSearch, $options: 'i' } },
      { email: { $regex: escapedSearch, $options: 'i' } },
    ];
  }

  const [users, total] = await Promise.all([
    User.find(filter)
      .sort({ [safeSortField]: safeSortDirection, _id: -1 })
      .skip(skip)
      .limit(safeLimit),
    User.countDocuments(filter),
  ]);

  return {
    users: users.map((user) => user.toSafeObject()),
    pagination: {
      page: safePage,
      limit: safeLimit,
      total,
      pages: Math.ceil(total / safeLimit),
    },
  };
};

export const getUserById = async (userId) => {
  const user = await User.findById(userId);
  if (!user) {
    throw new AppError('User not found', 404);
  }
  return user.toSafeObject();
};

export const updateUserStatus = async ({ targetUserId, isActive, actingAdminId }) => {
  if (targetUserId === actingAdminId && isActive === false) {
    throw new AppError('Administrators cannot disable their own account', 400);
  }

  const user = await User.findById(targetUserId);
  if (!user) {
    throw new AppError('User not found', 404);
  }

  const wasActive = Boolean(user.isActive);
  user.isActive = isActive;
  await user.save();

  if (!isActive) {
    await revokeAllUserRefreshTokens(user._id);
  } else if (!wasActive && isActive === true) {
    // Re-enable skipped schedules immediately on user reactivation without queuing duplicates.
    await Website.updateMany(
      { user: user._id, status: 'active', schedulerSkippedAt: { $ne: null } },
      { $set: { nextAuditAt: new Date(), schedulerSkippedAt: null } }
    );
  }

  return user.toSafeObject();
};
