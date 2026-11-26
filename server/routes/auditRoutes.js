import { Router } from 'express';
import {
  generateAuditRecommendationsHandler,
  getAuditRecommendationsHandler,
} from '../controllers/aiRecommendationController.js';
import {
  getAuditDetail,
  getAuditPages,
  getAudits,
} from '../controllers/auditController.js';
import { authenticateUser } from '../middleware/authMiddleware.js';
import { aiRecommendationGenerateLimiter } from '../middleware/rateLimitMiddleware.js';
import { requireAiAccess } from '../middleware/subscriptionMiddleware.js';
import { validateBody, validateParams, validateQuery } from '../middleware/validateMiddleware.js';
import { generateAiRecommendationsSchema } from '../validators/aiRecommendationValidators.js';
import {
  auditIdParamSchema,
  listAuditPagesQuerySchema,
  listAuditsQuerySchema,
} from '../validators/auditValidators.js';

const router = Router();

router.use(authenticateUser);

router.get('/', validateQuery(listAuditsQuerySchema), getAudits);
router.get('/:id', validateParams(auditIdParamSchema), getAuditDetail);
router.get(
  '/:id/pages',
  validateParams(auditIdParamSchema),
  validateQuery(listAuditPagesQuerySchema),
  getAuditPages
);
router.get(
  '/:id/recommendations',
  validateParams(auditIdParamSchema),
  requireAiAccess,
  getAuditRecommendationsHandler
);
router.post(
  '/:id/recommendations',
  aiRecommendationGenerateLimiter,
  validateParams(auditIdParamSchema),
  requireAiAccess,
  validateBody(generateAiRecommendationsSchema),
  generateAuditRecommendationsHandler
);

export default router;
