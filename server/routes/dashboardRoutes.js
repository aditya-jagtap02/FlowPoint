import { Router } from 'express';
import { getDashboardSummary } from '../controllers/auditController.js';
import { authenticateUser } from '../middleware/authMiddleware.js';

const router = Router();

router.use(authenticateUser);

router.get('/summary', getDashboardSummary);

export default router;
