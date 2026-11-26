import mongoose from 'mongoose';
import { createAuditScheduler } from '../../jobs/auditScheduler.js';
import { createAuditWorker } from '../../workers/auditWorker.js';
import { WORKER_DEFAULTS } from '../../workers/workerConfig.js';
import { logAuditEvent } from '../../utils/auditLogger.js';

let activeRuntime = null;

export const startAuditRuntime = ({
  enableWorker = process.env.ENABLE_AUDIT_WORKER !== 'false',
  enableScheduler = process.env.ENABLE_AUDIT_SCHEDULER !== 'false',
  workerOptions = {},
  schedulerOptions = {},
} = {}) => {
  if (mongoose.connection.readyState !== 1) {
    throw new Error('Cannot start background audit runtime before MongoDB connects');
  }

  if (activeRuntime) {
    return {
      alreadyRunning: true,
      worker: activeRuntime.worker,
      scheduler: activeRuntime.scheduler,
    };
  }

  const worker = enableWorker ? createAuditWorker(workerOptions) : null;
  const scheduler = enableScheduler ? createAuditScheduler(schedulerOptions) : null;

  if (worker) {
    worker.start();
  }
  if (scheduler) {
    scheduler.start();
  }

  activeRuntime = { worker, scheduler };

  logAuditEvent('audit_runtime_started', {
    workerEnabled: Boolean(worker),
    schedulerEnabled: Boolean(scheduler),
    workerId: worker?.workerId || null,
    schedulerId: scheduler?.schedulerId || null,
  });

  return {
    alreadyRunning: false,
    worker,
    scheduler,
  };
};

export const stopAuditRuntime = async ({
  graceMs = WORKER_DEFAULTS.SHUTDOWN_GRACE_MS,
} = {}) => {
  if (!activeRuntime) {
    return { stopped: true, wasRunning: false };
  }

  const { worker, scheduler } = activeRuntime;
  activeRuntime = null;

  if (scheduler) {
    await scheduler.stop();
  }

  let workerDrainResult = { drained: true, activeRemaining: 0 };
  if (worker) {
    workerDrainResult = await worker.stop({ graceMs });
  }

  logAuditEvent('audit_runtime_stopped', {
    drained: workerDrainResult.drained,
    activeRemaining: workerDrainResult.activeRemaining,
  });

  return {
    stopped: true,
    wasRunning: true,
    workerDrainResult,
  };
};

export const getAuditRuntimeState = () => ({
  isRunning: Boolean(activeRuntime),
  worker: activeRuntime?.worker?.getState() || null,
  scheduler: activeRuntime?.scheduler?.getState() || null,
});
