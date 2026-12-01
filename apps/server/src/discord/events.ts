import type { Client, ClientEvents } from 'discord.js';
import type { Logger } from '../logger';

/** Subscribe to a discord.js event with error isolation (one failing module never breaks others). */
export function listen<K extends keyof ClientEvents>(client: Client, log: Logger, event: K, handler: (...args: ClientEvents[K]) => unknown): void {
  client.on(event, (...args: ClientEvents[K]) => {
    Promise.resolve()
      .then(() => handler(...args))
      .catch((err) => log.error({ err, event }, 'Discord event handler failed'));
  });
}

/** Run independent steps sequentially, logging (not throwing) individual failures. */
export async function steps(log: Logger, context: Record<string, unknown>, ...fns: (() => unknown)[]): Promise<void> {
  for (const fn of fns) {
    try {
      await fn();
    } catch (err) {
      log.error({ err, ...context }, 'Event step failed');
    }
  }
}
