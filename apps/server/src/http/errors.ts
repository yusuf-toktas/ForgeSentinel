import type { ApiErrorBody } from '@forge/shared';
import { DiscordAPIError, RESTJSONErrorCodes } from 'discord.js';
import type { FastifyError, FastifyInstance, FastifyReply } from 'fastify';
import { ZodError, type z } from 'zod';
import { ConfigConflictError } from '../core/configs';

export class HttpError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly extra: Partial<ApiErrorBody> = {},
  ) {
    super(message);
  }
}

export const notFound = (what = 'Resource') => new HttpError(404, 'not_found', `${what} not found`);
export const forbidden = (message = 'You do not have permission to do this') => new HttpError(403, 'forbidden', message);
export const badRequest = (message: string, issues?: ApiErrorBody['issues']) => new HttpError(400, 'bad_request', message, issues ? { issues } : {});
export const conflict = (message: string) => new HttpError(409, 'conflict', message);
export const unavailable = (message: string) => new HttpError(503, 'unavailable', message);

/** Parse untrusted input with a zod schema (throws a 400 with field issues). */
export function parseBody<T extends z.ZodType>(schema: T, data: unknown): z.infer<T> {
  return schema.parse(data);
}

/**
 * Error and 404 handling. `spaFallback` (set when the dashboard build exists) answers browser
 * navigations to unknown non-API paths with the single-page app; everything else gets JSON.
 */
export function installErrorHandler(app: FastifyInstance, spaFallback?: (reply: FastifyReply) => FastifyReply): void {
  app.setErrorHandler((err: FastifyError | Error, req, reply) => {
    const send = (status: number, body: ApiErrorBody) => reply.status(status).send(body);
    if (err instanceof ZodError) {
      return send(400, {
        error: 'validation',
        message: 'Some fields are invalid',
        issues: err.issues.map((i) => ({ path: i.path.join('.'), message: i.message })),
      });
    }
    if (err instanceof HttpError) return send(err.status, { error: err.code, message: err.message, ...err.extra });
    if (err instanceof ConfigConflictError) return send(409, { error: 'conflict', message: err.message });
    if (err instanceof DiscordAPIError) {
      req.log.warn({ code: err.code, status: err.status, method: err.method, url: err.url }, 'Discord API error');
      if (err.code === RESTJSONErrorCodes.MissingPermissions) {
        return send(403, { error: 'discord_missing_permissions', message: 'Discord refused: Forge Sentinel is missing a permission or its role is too low.' });
      }
      if (err.code === RESTJSONErrorCodes.UnknownMember || err.code === RESTJSONErrorCodes.UnknownUser) {
        return send(404, { error: 'discord_unknown_member', message: 'That member is not in the server.' });
      }
      if (err.status === 429) return send(429, { error: 'discord_rate_limited', message: 'Discord rate limit reached, try again shortly.' });
      return send(502, { error: 'discord_error', message: `Discord rejected the request: ${err.message}` });
    }
    const fe = err as FastifyError;
    if (fe.statusCode && fe.statusCode < 500) {
      return send(fe.statusCode, { error: fe.code ?? 'request_error', message: fe.message });
    }
    req.log.error({ err }, 'Unhandled request error');
    return send(500, { error: 'internal', message: 'Internal server error' });
  });
  app.setNotFoundHandler((req, reply) => {
    if (spaFallback && req.method === 'GET' && !req.url.startsWith('/api/') && (req.headers.accept ?? '').includes('text/html')) return spaFallback(reply);
    return reply.status(404).send({ error: 'not_found', message: 'Route not found' });
  });
}
