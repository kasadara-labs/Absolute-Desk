import { buildApp } from './app.js';
import { loadConfig } from './config.js';
import { migrate } from './db/migrate.js';
import { createPool } from './db/pool.js';
import { startWorker } from './jobs/worker.js';
import { createLogger } from './lib/logger.js';
import { ensureBranding } from './modules/branding.js';
import { createSmtpSender } from './modules/email.js';
import { FileStore } from './modules/files.js';
import path from 'node:path';

async function main(): Promise<void> {
  const config = loadConfig();
  const log = createLogger(config);
  if (process.env.ABSOLUTE_DESK_MIGRATE_ON_START !== 'false') {
    const r = await migrate(config.migrationDatabaseUrl, undefined, (m) => log.info(m));
    log.info({ applied: r.applied.length }, 'database schema is current');
  }
  const pool = createPool(config.databaseUrl, config.dbPoolMax);
  await ensureBranding(pool, config.brandingFile, (m) => log.info(m));
  const app = await buildApp({ config, pool, log });
  let stopWorker: (() => Promise<void>) | null = null;
  if (config.runWorkerInApp) {
    stopWorker = await startWorker({
      config, pool, log, mail: config.email.enabled ? createSmtpSender(config.email) : null,
      files: new FileStore(path.join(config.dataDir, 'attachments')), brandFiles: new FileStore(path.join(config.dataDir, 'brand')),
    });
  }
  await app.listen({ port: config.port, host: config.host });
  const shutdown = async (signal: string) => {
    log.info({ signal }, 'shutting down');
    const timer = setTimeout(() => process.exit(1), 25_000);
    timer.unref();
    await app.close();
    if (stopWorker) await stopWorker();
    await pool.end();
    process.exit(0);
  };
  process.once('SIGTERM', () => void shutdown('SIGTERM'));
  process.once('SIGINT', () => void shutdown('SIGINT'));
}

main().catch((err: Error) => {
  console.error(JSON.stringify({ level: 'fatal', msg: 'startup failed', error: err.message }));
  process.exit(1);
});
