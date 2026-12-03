import path from 'node:path';
import { loadConfig } from './config.js';
import { createPool } from './db/pool.js';
import { startWorker } from './jobs/worker.js';
import { createLogger } from './lib/logger.js';
import { createSmtpSender } from './modules/email.js';
import { FileStore } from './modules/files.js';

async function main(): Promise<void> {
  const config = loadConfig();
  const log = createLogger(config);
  const pool = createPool(config.databaseUrl, 5);
  // Wait for the app container to finish migrations before scheduling jobs.
  for (let i = 0; ; i++) {
    try {
      await pool.query('SELECT 1 FROM schema_migrations LIMIT 1');
      break;
    } catch {
      if (i > 60) throw new Error('database schema not ready');
      await new Promise((r) => setTimeout(r, 2000));
    }
  }
  const stop = await startWorker({
    config, pool, log, mail: config.email.enabled ? createSmtpSender(config.email) : null,
    files: new FileStore(path.join(config.dataDir, 'attachments')), brandFiles: new FileStore(path.join(config.dataDir, 'brand')),
  });
  const shutdown = async () => {
    const t = setTimeout(() => process.exit(1), 25_000);
    t.unref();
    await stop();
    await pool.end();
    process.exit(0);
  };
  process.once('SIGTERM', () => void shutdown());
  process.once('SIGINT', () => void shutdown());
}

main().catch((err: Error) => {
  console.error(JSON.stringify({ level: 'fatal', msg: 'worker startup failed', error: err.message }));
  process.exit(1);
});
