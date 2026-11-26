import { Router } from 'express';
import { getUser, getUsers, patchUserStatus } from '../controllers/adminController.js';
import { authenticateUser, authorizeRoles } from '../middleware/authMiddleware.js';
import { validateBody, validateParams, validateQuery } from '../middleware/validateMiddleware.js';
import {
  listUsersQuerySchema,
  updateUserStatusSchema,
  userIdParamSchema,
} from '../validators/adminValidators.js';

const router = Router();

router.use(authenticateUser, authorizeRoles('admin'));

router.get('/users', validateQuery(listUsersQuerySchema), getUsers);
router.get('/users/:id', validateParams(userIdParamSchema), getUser);
router.patch(
  '/users/:id/status',
  validateParams(userIdParamSchema),
  validateBody(updateUserStatusSchema),
  patchUserStatus
);

export default router;
