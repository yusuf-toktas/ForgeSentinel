import { and, eq } from 'drizzle-orm';
import { randomToken, sha256 } from '../../core/crypto';
import { safeFetch } from '../../core/safe-fetch';
import { caseEvidence } from '../../db/schema';
import type { Core } from '../../types';

const MAX_BYTES = 8 * 1024 * 1024;

/** Detect the real file type from its first bytes; the client-declared type is never trusted. */
export function sniffMime(buf: Buffer): { mime: string; ext: string } | null {
  const starts = (...bytes: number[]) => bytes.every((b, i) => buf[i] === b);
  if (starts(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a)) return { mime: 'image/png', ext: 'png' };
  if (starts(0xff, 0xd8, 0xff)) return { mime: 'image/jpeg', ext: 'jpg' };
  if (starts(0x47, 0x49, 0x46, 0x38)) return { mime: 'image/gif', ext: 'gif' };
  if (starts(0x52, 0x49, 0x46, 0x46) && buf.subarray(8, 12).toString('ascii') === 'WEBP') return { mime: 'image/webp', ext: 'webp' };
  if (starts(0x25, 0x50, 0x44, 0x46, 0x2d)) return { mime: 'application/pdf', ext: 'pdf' };
  const head = buf.subarray(0, 4096);
  if (!head.includes(0) && Buffer.from(head.toString('utf8'), 'utf8').equals(head)) return { mime: 'text/plain', ext: 'txt' };
  return null;
}

export const IMAGE_MIMES = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp']);

export class EvidenceService {
  constructor(private readonly core: Core) {}

  async addFile(guildId: string, caseId: number, data: Buffer, filename: string, addedBy: string) {
    if (data.length === 0 || data.length > MAX_BYTES) throw new Error('Evidence files must be between 1 byte and 8 MB');
    const type = sniffMime(data);
    if (!type) throw new Error('Unsupported file type (allowed: PNG, JPEG, GIF, WEBP, PDF, plain text)');
    const key = `${randomToken(18)}.${type.ext}`;
    await this.core.storage.write('evidence', key, data);
    const [row] = await this.core.db
      .insert(caseEvidence)
      .values({
        guildId,
        caseId,
        kind: 'file',
        filename: filename.replace(/[^\w .()-]/g, '_').slice(0, 120) || `evidence.${type.ext}`,
        mime: type.mime,
        size: data.length,
        storageKey: key,
        addedBy,
      })
      .returning();
    await this.core.audit.record({ guildId, actorId: addedBy, actorType: 'user', source: 'dashboard', action: 'moderation.evidence_add', targetType: 'case', targetId: String(caseId), details: { sha256: sha256(data), size: data.length, mime: type.mime } });
    return row!;
  }

  async addUrl(guildId: string, caseId: number, url: string, addedBy: string) {
    const parsed = new URL(url);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') throw new Error('Only http(s) links are accepted');
    const [row] = await this.core.db.insert(caseEvidence).values({ guildId, caseId, kind: 'url', url: parsed.toString().slice(0, 1000), addedBy }).returning();
    return row!;
  }

  /** Copy a Discord attachment (only from Discord's CDN hosts) into evidence storage. */
  async addDiscordAttachment(guildId: string, caseId: number, attachmentUrl: string, filename: string, addedBy: string) {
    const cdn = new URL(this.core.config.discordCdnBase);
    const res = await safeFetch(attachmentUrl, {
      allowedHosts: [cdn.host, 'cdn.discordapp.com', 'media.discordapp.net'],
      allowHttp: cdn.protocol === 'http:',
      maxBytes: MAX_BYTES,
    });
    if (res.status !== 200) throw new Error(`Could not download the attachment (HTTP ${res.status})`);
    return this.addFile(guildId, caseId, res.body, filename, addedBy);
  }

  async get(guildId: string, evidenceId: number) {
    const [row] = await this.core.db.select().from(caseEvidence).where(and(eq(caseEvidence.guildId, guildId), eq(caseEvidence.id, evidenceId)));
    return row ?? null;
  }
}
