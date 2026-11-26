export const PLAN_IDS = Object.freeze({
  FREE: 'FREE',
  PRO: 'PRO',
  BUSINESS: 'BUSINESS',
});

export const PLAN_TIER_ORDER = Object.freeze({
  FREE: 0,
  PRO: 1,
  BUSINESS: 2,
});

export const PLANS = Object.freeze({
  FREE: Object.freeze({
    id: 'FREE',
    name: 'Free',
    tierOrder: PLAN_TIER_ORDER.FREE,
    description: 'Essential monitoring for a single personal or staging website.',
    priceMonthly: 0,
    amountInSubunits: 0,
    currency: 'INR',
    maxWebsites: 1,
    isUnlimitedWebsites: false,
    auditFrequencyMinutes: 24 * 60,
    auditFrequencyLabel: '24 hours',
    manualAuditsPerDay: 2,
    aiSuggestionsEnabled: false,
    jobPriority: 'normal',
    features: [
      'Up to 1 website',
      'Automated audits every 24 hours',
      'Core audit reports & history',
      'Normal job queue priority',
    ],
  }),
  PRO: Object.freeze({
    id: 'PRO',
    name: 'Pro',
    tierOrder: PLAN_TIER_ORDER.PRO,
    description: 'Hourly monitoring and AI optimization insights for growing teams.',
    priceMonthly: 1999,
    amountInSubunits: 199900,
    currency: 'INR',
    maxWebsites: 10,
    isUnlimitedWebsites: false,
    auditFrequencyMinutes: 60,
    auditFrequencyLabel: '1 hour',
    manualAuditsPerDay: 20,
    aiSuggestionsEnabled: true,
    jobPriority: 'normal',
    features: [
      'Up to 10 websites',
      'Automated audits every 1 hour',
      'AI-powered optimization suggestions',
      'Normal job queue priority',
    ],
  }),
  BUSINESS: Object.freeze({
    id: 'BUSINESS',
    name: 'Business',
    tierOrder: PLAN_TIER_ORDER.BUSINESS,
    description: 'High-frequency auditing and priority execution at unlimited scale.',
    priceMonthly: 4999,
    amountInSubunits: 499900,
    currency: 'INR',
    maxWebsites: null,
    isUnlimitedWebsites: true,
    auditFrequencyMinutes: 15,
    auditFrequencyLabel: '15 minutes',
    manualAuditsPerDay: 100,
    aiSuggestionsEnabled: true,
    jobPriority: 'high',
    features: [
      'Unlimited websites',
      'Automated audits every 15 minutes',
      'AI-powered optimization suggestions',
      'High job queue priority',
    ],
  }),
});

export const PLAN_LIST = Object.freeze([PLANS.FREE, PLANS.PRO, PLANS.BUSINESS]);

export const getPlanConfig = (planId) => PLANS[planId] || null;

export const isPaidPlan = (planId) => planId === PLAN_IDS.PRO || planId === PLAN_IDS.BUSINESS;

export const isUpgrade = (currentPlanId, targetPlanId) =>
  (PLAN_TIER_ORDER[targetPlanId] ?? -1) > (PLAN_TIER_ORDER[currentPlanId] ?? -1);
