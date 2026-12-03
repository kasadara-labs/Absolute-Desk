import { loadConfig } from '../config.js';
import { migrate } from './migrate.js';
import { createLogger } from '../lib/logger.js';

const config = loadConfig();
const log = createLogger(config);
migrate(config.migrationDatabaseUrl, undefined, (m) => log.info(m))
  .then((r) => {
    log.info({ applied: r.applied, alreadyApplied: r.skipped }, 'migrations complete');
  })
  .catch((err: Error) => {
    log.error({ err: { message: err.message } }, 'migration failed');
    process.exitCode = 1;
  });
