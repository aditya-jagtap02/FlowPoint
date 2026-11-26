import { Router } from 'express';
import {
  cancelSubscription,
  changePlan,
  checkout,
  getPlans,
  getSubscription,
  handleWebhook,
  mockComplete,
  selectActiveWebsite,
  verifyPayment,
} from '../controllers/billingController.js';
import { authenticateUser } from '../middleware/authMiddleware.js';
import {
  billingCancelLimiter,
  billingCheckoutLimiter,
  billingPlanChangeLimiter,
  billingVerifyLimiter,
} from '../middleware/rateLimitMiddleware.js';
import { validateBody } from '../middleware/validateMiddleware.js';
import {
  changePlanSchema,
  checkoutSchema,
  mockCompleteSchema,
  selectActiveWebsiteSchema,
  verifyPaymentSchema,
} from '../validators/billingValidators.js';

const router = Router();

router.get('/plans', getPlans);
router.post('/webhook', handleWebhook);

router.use(authenticateUser);

router.get('/subscription', getSubscription);
router.post('/checkout', billingCheckoutLimiter, validateBody(checkoutSchema), checkout);
router.post('/verify', billingVerifyLimiter, validateBody(verifyPaymentSchema), verifyPayment);
router.post('/mock/complete', billingVerifyLimiter, validateBody(mockCompleteSchema), mockComplete);
router.post('/cancel', billingCancelLimiter, cancelSubscription);
router.post('/change-plan', billingPlanChangeLimiter, validateBody(changePlanSchema), changePlan);
router.post('/websites/select-active', validateBody(selectActiveWebsiteSchema), selectActiveWebsite);

export default router;
