import pino, { type Logger } from 'pino';

export type { Logger };

/** Paths that may carry credentials. They are replaced before a log line is written. */
export const REDACT_PATHS = [
  'req.headers.cookie',
  'req.headers.authorization',
  'req.headers["x-csrf-token"]',
  'req.headers["cf-access-jwt-assertion"]',
  'req.headers["x-hub-signature-256"]',
  'res.headers["set-cookie"]',
  '*.token',
  '*.accessToken',
  '*.access_token',
  '*.refresh_token',
  '*.client_secret',
  '*.clientSecret',
  '*.password',
  '*.secret',
  '*.webhookSecret',
  '*.code_verifier',
  '*.authorization',
];

/** Process-wide error counter shown in System Health. */
export const errorStats = { errors: 0, lastErrorAt: null as Date | null };

export function createLogger(level: string, pretty = false): Logger {
  return pino({
    level,
    hooks: {
      logMethod(args, method, lvl) {
        if (lvl >= 50) {
          errorStats.errors++;
          errorStats.lastErrorAt = new Date();
        }
        return method.apply(this, args);
      },
    },
    redact: { paths: REDACT_PATHS, censor: '[redacted]' },
    base: { app: 'forge-sentinel' },
    ...(pretty ? { transport: { target: 'pino-pretty', options: { translateTime: 'HH:MM:ss', ignore: 'pid,hostname,app' } } } : {}),
  });
}
