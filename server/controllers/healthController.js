import { getHealthStatus } from '../services/healthService.js';

export const checkHealth = (_req, res) => {
  const health = getHealthStatus();
  const statusCode = health.database.connected ? 200 : 503;
  res.status(statusCode).json(health);
};
