import { PLAN_LIST } from '../config/plans.js';
import { getBillingProvider } from '../services/billing/providerFactory.js';
import {
  cancelUserSubscription,
  changeSubscriptionPlan,
  completeMockCheckout,
  getSubscriptionDetails,
  initiateCheckout,
  processWebhook,
  selectActiveWebsiteForUser,
  verifyAndCapturePayment,
} from '../services/billing/SubscriptionService.js';

export const getPlans = (_req, res) => {
  res.status(200).json({
    success: true,
    billingProvider: getBillingProvider().providerName,
    plans: PLAN_LIST,
  });
};

export const getSubscription = async (req, res, next) => {
  try {
    const details = await getSubscriptionDetails(req.user.id);
    res.status(200).json({
      success: true,
      ...details,
    });
  } catch (error) {
    next(error);
  }
};

export const checkout = async (req, res, next) => {
  try {
    const orderDetails = await initiateCheckout({
      userId: req.user.id,
      planId: req.body.plan,
    });

    res.status(201).json({
      success: true,
      checkout: orderDetails,
    });
  } catch (error) {
    next(error);
  }
};

export const verifyPayment = async (req, res, next) => {
  try {
    const result = await verifyAndCapturePayment({
      userId: req.user.id,
      orderId: req.body.orderId,
      paymentId: req.body.paymentId,
      signature: req.body.signature,
    });

    res.status(200).json({
      success: true,
      ...result,
    });
  } catch (error) {
    next(error);
  }
};

export const mockComplete = async (req, res, next) => {
  try {
    const result = await completeMockCheckout({
      userId: req.user.id,
      orderId: req.body.orderId,
      outcome: req.body.outcome,
      failureReason: req.body.failureReason,
    });

    res.status(200).json({
      success: true,
      ...result,
    });
  } catch (error) {
    next(error);
  }
};

export const handleWebhook = async (req, res, next) => {
  try {
    const signature = req.get('x-razorpay-signature');
    const eventIdHeader = req.get('x-razorpay-event-id');

    const result = await processWebhook({
      rawBody: req.body,
      signature,
      eventIdHeader,
    });

    res.status(200).json({
      success: true,
      ...result,
    });
  } catch (error) {
    next(error);
  }
};

export const cancelSubscription = async (req, res, next) => {
  try {
    const details = await cancelUserSubscription(req.user.id);
    res.status(200).json({
      success: true,
      ...details,
    });
  } catch (error) {
    next(error);
  }
};

export const changePlan = async (req, res, next) => {
  try {
    const details = await changeSubscriptionPlan({
      userId: req.user.id,
      targetPlanId: req.body.plan,
      activeWebsiteId: req.body.activeWebsiteId,
    });

    res.status(200).json({
      success: true,
      ...details,
    });
  } catch (error) {
    next(error);
  }
};

export const selectActiveWebsite = async (req, res, next) => {
  try {
    const details = await selectActiveWebsiteForUser({
      userId: req.user.id,
      websiteId: req.body.websiteId,
    });

    res.status(200).json({
      success: true,
      ...details,
    });
  } catch (error) {
    next(error);
  }
};
