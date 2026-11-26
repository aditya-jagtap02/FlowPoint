import { Router } from 'express';
import {
  forgotPassword,
  getMe,
  handleResetPassword,
  login,
  logout,
  refresh,
  register,
} from '../controllers/authController.js';
import { authenticateUser } from '../middleware/authMiddleware.js';
import { verifyCsrfProtection } from '../middleware/csrfMiddleware.js';
import {
  forgotPasswordLimiter,
  loginLimiter,
  refreshLimiter,
  registerLimiter,
} from '../middleware/rateLimitMiddleware.js';
import { validateBody } from '../middleware/validateMiddleware.js';
import {
  forgotPasswordSchema,
  loginSchema,
  registerSchema,
  resetPasswordSchema,
} from '../validators/authValidators.js';

const router = Router();

router.post('/register', registerLimiter, validateBody(registerSchema), register);
router.post('/login', loginLimiter, validateBody(loginSchema), login);
router.post('/refresh', refreshLimiter, verifyCsrfProtection, refresh);
router.post('/logout', verifyCsrfProtection, logout);
router.post(
  '/forgot-password',
  forgotPasswordLimiter,
  validateBody(forgotPasswordSchema),
  forgotPassword
);
router.post(
  '/reset-password',
  forgotPasswordLimiter,
  validateBody(resetPasswordSchema),
  handleResetPassword
);
router.get('/me', authenticateUser, getMe);

export default router;
