import type { LiveNotification } from '@forge/shared';
import type { Logger } from '../logger';

/** Internal, in-process events between modules. Handlers run asynchronously and are isolated. */
export interface AppEvents {
  'case.created': { guildId: string; caseId: number; caseNumber: number; type: string; targetId: string; moderatorId: string };
  'case.updated': { guildId: string; caseId: number };
  'incident.created': { guildId: string; incidentId: number; kind: string; severity: string; title: string };
  'incident.updated': { guildId: string; incidentId: number };
  'lockdown.changed': { guildId: string; active: boolean; lockdownId: number };
  'security.level': { guildId: string; level: 'normal' | 'elevated' | 'high'; previous: string };
  'member.verified': { guildId: string; userId: string; method: string };
  'member.joined': { guildId: string; userId: string };
  'member.left': { guildId: string; userId: string };
  'level.up': { guildId: string; userId: string; level: number; channelId: string | null };
  'ticket.updated': { guildId: string; ticketId: number; status: string };
  'suggestion.status': { guildId: string; suggestionId: number; status: string };
  'appeal.updated': { guildId: string; appealId: number; status: string };
  'config.updated': { guildId: string; module: string; actorId: string | null; version: number };
  'builder.progress': { guildId: string; runId: number; done: number; total: number; current: string; status: string };
  'builder.finished': { guildId: string; runId: number; status: string };
  'backup.finished': { guildId: string; backupId: number };
  'permissions.changed': { guildId: string; userId: string };
  notification: { guildId: string; notification: LiveNotification };
}

type Handler<T> = (payload: T) => void | Promise<void>;

export class EventBus {
  private handlers = new Map<keyof AppEvents, Set<Handler<any>>>();

  constructor(private readonly log: Logger) {}

  on<K extends keyof AppEvents>(event: K, handler: Handler<AppEvents[K]>): () => void {
    let set = this.handlers.get(event);
    if (!set) this.handlers.set(event, (set = new Set()));
    set.add(handler);
    return () => set.delete(handler);
  }

  emit<K extends keyof AppEvents>(event: K, payload: AppEvents[K]): void {
    for (const handler of this.handlers.get(event) ?? []) {
      queueMicrotask(() => {
        Promise.resolve()
          .then(() => handler(payload))
          .catch((err) => this.log.error({ err, event }, 'Event handler failed'));
      });
    }
  }
}
