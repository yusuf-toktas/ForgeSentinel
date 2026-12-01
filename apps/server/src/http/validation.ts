import { snowflakeSchema } from '@forge/shared';
import { z } from 'zod';
import { badRequest, forbidden, HttpError, notFound } from './errors';
import { ModerationError } from '../modules/moderation/service';

export const pageQuery = z.object({
  page: z.coerce.number().int().min(1).max(100_000).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(25),
});

export const idParam = z.object({ id: z.coerce.number().int().positive() });
export const snowflake = snowflakeSchema;

/** Convert domain errors from services into HTTP errors with clear messages. */
export async function call<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (err) {
    if (err instanceof ModerationError) {
      if (err.code === 'denied') throw forbidden(err.message);
      if (err.code === 'not_found') throw notFound(err.message.replace(/ not found\.?$/, ''));
      if (err.code === 'invalid') throw badRequest(err.message);
      throw new HttpError(502, 'discord_error', err.message);
    }
    throw err;
  }
}
