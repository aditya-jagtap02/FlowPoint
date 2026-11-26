import app from './app.js';
import { connectDB, disconnectDB } from './config/db.js';
import { env } from './config/env.js';
import { startAuditRuntime, stopAuditRuntime } from './services/audits/auditRuntime.js';

const startServer = async () => {
  try {
    await connectDB(env.MONGODB_URI);

    if (env.NODE_ENV !== 'test') {
      startAuditRuntime();
    }

    const server = app.listen(env.PORT, () => {
      console.info(`[server] FlowPilot API listening on port ${env.PORT} (${env.NODE_ENV})`);
    });

    let shuttingDown = false;
    const shutdown = async (signal) => {
      if (shuttingDown) {
        return;
      }
      shuttingDown = true;
      console.info(`[server] Received ${signal}. Shutting down gracefully...`);

      try {
        await stopAuditRuntime();
      } catch (err) {
        console.error(`[server] Error stopping background audit runtime: ${err.message}`);
      }

      server.close(async () => {
        await disconnectDB();
        process.exit(0);
      });
    };

    process.on('SIGINT', () => shutdown('SIGINT'));
    process.on('SIGTERM', () => shutdown('SIGTERM'));
  } catch (error) {
    console.error(`[server] Startup aborted: ${error.message}`);
    await stopAuditRuntime({ graceMs: 1_000 }).catch(() => {});
    await disconnectDB().catch(() => {});
    process.exit(1);
  }
};

startServer();

export default app;
