import { getPlanConfig } from '../config/plans.js';

export const WORKER_DEFAULTS = Object.freeze({
  POLL_INTERVAL_MS: 2_000,
  LEASE_DURATION_MS: 30_000,
  HEARTBEAT_INTERVAL_MS: 8_000,
  MAX_ATTEMPTS: 3,
  BASE_BACKOFF_MS: 5_000,
  MAX_BACKOFF_MS: 120_000,
  SHUTDOWN_GRACE_MS: 15_000,
  FAIRNESS_HIGH_STREAK_LIMIT: 3,
  NORMAL_AGING_THRESHOLD_MS: 5 * 60 * 1000,
});

export const SCHEDULER_DEFAULTS = Object.freeze({
  CRON_EXPRESSION: '* * * * *',
  LOCK_KEY: 'audit_scheduler',
  LEASE_DURATION_MS: 50_000,
  BATCH_LIMIT: 50,
  SKIP_BACKOFF_MINUTES: 30,
});

export const PRIORITY_WEIGHTS = Object.freeze({
  normal: 1,
  high: 10,
});

export const resolvePriorityForPlan = (planId) => {
  const planConfig = getPlanConfig(planId);
  const priority = planConfig?.jobPriority === 'high' ? 'high' : 'normal';
  return {
    priority,
    priorityWeight: PRIORITY_WEIGHTS[priority] ?? PRIORITY_WEIGHTS.normal,
  };
};
