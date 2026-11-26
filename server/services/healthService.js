import { getDatabaseStatus } from '../config/db.js';
import { env } from '../config/env.js';

export const getHealthStatus = () => {
  const database = getDatabaseStatus();
  const isHealthy = database.connected;

  return {
    success: isHealthy,
    service: 'flowpilot-api',
    status: isHealthy ? 'ok' : 'degraded',
    api: 'available',
    environment: env.NODE_ENV,
    uptimeSeconds: Math.floor(process.uptime()),
    timestamp: new Date().toISOString(),
    database,
  };
};
