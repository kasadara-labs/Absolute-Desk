import pino from 'pino';
import type { AppConfig } from '../config.js';

export const REDACT_PATHS = [
  'req.headers.cookie',
  'req.headers.authorization',
  'req.headers["x-csrf-token"]',
  'res.headers["set-cookie"]',
  '*.password',
  '*.secret',
  '*.clientSecret',
  '*.token',
  '*.code_verifier',
];

export function createLogger(config: Pick<AppConfig, 'logLevel' | 'env'>): pino.Logger {
  return pino({
    level: config.env === 'test' ? 'silent' : config.logLevel,
    redact: { paths: REDACT_PATHS, censor: '[redacted]' },
    base: { service: 'absolute-desk' },
    timestamp: pino.stdTimeFunctions.isoTime,
  });
}
