import { Router } from 'express';
import {
  addWebsite,
  editWebsite,
  getWebsite,
  listWebsites,
  pauseUserWebsite,
  removeWebsite,
  resumeUserWebsite,
  triggerWebsiteAudit,
} from '../controllers/websiteController.js';
import { authenticateUser } from '../middleware/authMiddleware.js';
import { manualAuditTriggerLimiter } from '../middleware/rateLimitMiddleware.js';
import { enforceWebsiteLimit, requireActiveSubscription } from '../middleware/subscriptionMiddleware.js';
import { validateBody, validateParams, validateQuery } from '../middleware/validateMiddleware.js';
import {
  createWebsiteSchema,
  listWebsitesQuerySchema,
  updateWebsiteSchema,
  websiteIdParamSchema,
} from '../validators/websiteValidators.js';

const router = Router();

router.use(authenticateUser);

router.get('/', validateQuery(listWebsitesQuerySchema), listWebsites);
router.post('/', enforceWebsiteLimit, validateBody(createWebsiteSchema), addWebsite);
router.get('/:id', validateParams(websiteIdParamSchema), getWebsite);
router.patch(
  '/:id',
  validateParams(websiteIdParamSchema),
  validateBody(updateWebsiteSchema),
  editWebsite
);
router.patch('/:id/pause', validateParams(websiteIdParamSchema), pauseUserWebsite);
router.patch(
  '/:id/resume',
  validateParams(websiteIdParamSchema),
  requireActiveSubscription,
  resumeUserWebsite
);
router.delete('/:id', validateParams(websiteIdParamSchema), removeWebsite);
router.post(
  '/:id/audits',
  manualAuditTriggerLimiter,
  validateParams(websiteIdParamSchema),
  requireActiveSubscription,
  triggerWebsiteAudit
);

export default router;
