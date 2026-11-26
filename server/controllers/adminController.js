import { getUserById, listUsers, updateUserStatus } from '../services/adminService.js';

export const getUsers = async (req, res, next) => {
  try {
    const query = req.validatedQuery || {};
    const result = await listUsers({
      page: query.page,
      limit: query.limit,
      search: query.search,
      status: query.status,
      sortBy: query.sortBy,
      sortOrder: query.sortOrder,
    });

    res.status(200).json({
      success: true,
      ...result,
    });
  } catch (error) {
    next(error);
  }
};

export const getUser = async (req, res, next) => {
  try {
    const user = await getUserById(req.params.id);
    res.status(200).json({
      success: true,
      user,
    });
  } catch (error) {
    next(error);
  }
};

export const patchUserStatus = async (req, res, next) => {
  try {
    const user = await updateUserStatus({
      targetUserId: req.params.id,
      isActive: req.body.isActive,
      actingAdminId: req.user.id,
    });

    res.status(200).json({
      success: true,
      user,
    });
  } catch (error) {
    next(error);
  }
};
