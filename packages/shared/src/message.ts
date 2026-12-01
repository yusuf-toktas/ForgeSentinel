import { z } from 'zod';
import { LIMITS } from './limits';
import { snowflakeSchema } from './discord';
import { renderTemplate, type TemplateContext } from './template';

/**
 * Forge Sentinel's message format. It is close to Discord's JSON, but interactive components are
 * described as *actions* ("toggle role X", "open ticket category Y"); the server turns them into
 * custom IDs and re-validates every action when a member clicks.
 */

const VARIABLE_ONLY = /^\{[a-zA-Z][\w.]{0,40}\}$/;
export const imageUrlSchema = z
  .string()
  .max(2048)
  .refine((v) => /^https:\/\/\S+$/.test(v) || VARIABLE_ONLY.test(v) || /^attachment:\/\/[\w.-]+$/.test(v), {
    message: 'Must be an https:// URL, attachment:// name, or a variable such as {user.avatar}',
  });
export const linkUrlSchema = z
  .string()
  .max(512)
  .refine((v) => /^https?:\/\/\S+$/.test(v) || /^discord:\/\/\S+$/.test(v) || VARIABLE_ONLY.test(v), {
    message: 'Must be an http(s):// URL',
  });

export const embedFieldSchema = z.object({
  name: z.string().min(1).max(LIMITS.embedFieldName),
  value: z.string().min(1).max(LIMITS.embedFieldValue),
  inline: z.boolean().default(false),
});

export const embedSchema = z.object({
  title: z.string().max(LIMITS.embedTitle).optional(),
  description: z.string().max(LIMITS.embedDescription).optional(),
  url: linkUrlSchema.optional(),
  color: z.number().int().min(0).max(0xffffff).optional(),
  /** true → the send time is used as the embed timestamp */
  timestamp: z.boolean().optional(),
  author: z
    .object({ name: z.string().min(1).max(LIMITS.embedAuthor), url: linkUrlSchema.optional(), iconUrl: imageUrlSchema.optional() })
    .optional(),
  footer: z.object({ text: z.string().min(1).max(LIMITS.embedFooter), iconUrl: imageUrlSchema.optional() }).optional(),
  thumbnailUrl: imageUrlSchema.optional(),
  imageUrl: imageUrlSchema.optional(),
  fields: z.array(embedFieldSchema).max(LIMITS.embedFields).default([]),
});
export type Embed = z.infer<typeof embedSchema>;

export const buttonStyleSchema = z.enum(['primary', 'secondary', 'success', 'danger']);

export const componentActionSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('link'), url: linkUrlSchema }),
  z.object({ kind: z.literal('role'), roleId: snowflakeSchema, mode: z.enum(['toggle', 'add', 'remove']).default('toggle') }),
  z.object({ kind: z.literal('ticket'), category: z.string().regex(/^[a-z0-9-]{1,32}$/) }),
  z.object({ kind: z.literal('verify') }),
  z.object({ kind: z.literal('suggest') }),
]);
export type ComponentAction = z.infer<typeof componentActionSchema>;

export const buttonSchema = z
  .object({
    type: z.literal('button'),
    label: z.string().max(LIMITS.buttonLabel).optional(),
    emoji: z.string().max(64).optional(),
    style: buttonStyleSchema.default('secondary'),
    action: componentActionSchema,
    disabled: z.boolean().optional(),
  })
  .refine((b) => Boolean(b.label?.trim() || b.emoji?.trim()), { message: 'A button needs a label or an emoji' });

export const roleSelectSchema = z
  .object({
    type: z.literal('select'),
    placeholder: z.string().max(LIMITS.selectPlaceholder).optional(),
    minValues: z.number().int().min(0).max(25).default(0),
    maxValues: z.number().int().min(1).max(25).default(1),
    options: z
      .array(
        z.object({
          label: z.string().min(1).max(LIMITS.selectOptionLabel),
          description: z.string().max(LIMITS.selectOptionDescription).optional(),
          emoji: z.string().max(64).optional(),
          roleId: snowflakeSchema,
        }),
      )
      .min(1)
      .max(LIMITS.selectOptions),
  })
  .refine((s) => s.minValues <= s.maxValues && s.maxValues <= s.options.length, {
    message: 'Select menu min/max values must fit the number of options',
  });

export const actionRowSchema = z
  .object({ components: z.array(z.union([buttonSchema, roleSelectSchema])).min(1).max(LIMITS.buttonsPerRow) })
  .refine((row) => !row.components.some((c) => c.type === 'select') || row.components.length === 1, {
    message: 'A select menu must be alone in its row',
  });

export const messagePayloadSchema = z.object({
  content: z.string().max(LIMITS.messageContent).default(''),
  embeds: z.array(embedSchema).max(LIMITS.embedsPerMessage).default([]),
  rows: z.array(actionRowSchema).max(LIMITS.actionRows).default([]),
});
export type MessagePayload = z.infer<typeof messagePayloadSchema>;
export type MessageButton = z.infer<typeof buttonSchema>;
export type MessageSelect = z.infer<typeof roleSelectSchema>;

export interface MessageIssue {
  path: string;
  message: string;
}

export function embedCharCount(embed: Embed): number {
  return (
    (embed.title?.length ?? 0) +
    (embed.description?.length ?? 0) +
    (embed.author?.name.length ?? 0) +
    (embed.footer?.text.length ?? 0) +
    embed.fields.reduce((n, f) => n + f.name.length + f.value.length, 0)
  );
}

function embedIsEmpty(e: Embed): boolean {
  return !e.title && !e.description && !e.author && !e.footer && !e.imageUrl && !e.thumbnailUrl && e.fields.length === 0;
}

/** Full validation (schema + cross-field Discord rules). Empty array means valid. */
export function validateMessage(input: unknown): MessageIssue[] {
  const parsed = messagePayloadSchema.safeParse(input);
  if (!parsed.success) {
    return parsed.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message }));
  }
  const msg = parsed.data;
  const issues: MessageIssue[] = [];
  if (!msg.content.trim() && msg.embeds.length === 0) {
    issues.push({ path: 'content', message: 'A message needs text content or at least one embed' });
  }
  msg.embeds.forEach((e, i) => {
    if (embedIsEmpty(e)) issues.push({ path: `embeds.${i}`, message: 'Embed is empty' });
  });
  const total = msg.embeds.reduce((n, e) => n + embedCharCount(e), 0);
  if (total > LIMITS.embedTotal) {
    issues.push({ path: 'embeds', message: `Embeds contain ${total} characters; Discord allows ${LIMITS.embedTotal} in total` });
  }
  return issues;
}

function mapStrings<T>(value: T, fn: (s: string) => string, skipKeys: ReadonlySet<string>): T {
  if (typeof value === 'string') return fn(value) as T;
  if (Array.isArray(value)) return value.map((v) => mapStrings(v, fn, skipKeys)) as T;
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) out[k] = skipKeys.has(k) ? v : mapStrings(v, fn, skipKeys);
    return out as T;
  }
  return value;
}

const NON_TEMPLATED_KEYS = new Set(['roleId', 'category', 'kind', 'style', 'type']);

/** Substitute {variables} in every text field (never in IDs or action kinds). */
export function renderMessage(payload: MessagePayload, ctx: TemplateContext): MessagePayload {
  return mapStrings(payload, (s) => renderTemplate(s, ctx), NON_TEMPLATED_KEYS);
}

function clip(text: string | undefined, max: number): string | undefined {
  if (text === undefined) return undefined;
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

/**
 * After variables are substituted a message can exceed limits (e.g. a very long username).
 * Automated messages must still go out, so text is clipped to Discord's limits here.
 */
export function clipMessage(payload: MessagePayload): MessagePayload {
  const embeds = payload.embeds.map((e) => ({
    ...e,
    title: clip(e.title, LIMITS.embedTitle),
    description: clip(e.description, LIMITS.embedDescription),
    author: e.author ? { ...e.author, name: clip(e.author.name, LIMITS.embedAuthor) ?? '' } : undefined,
    footer: e.footer ? { ...e.footer, text: clip(e.footer.text, LIMITS.embedFooter) ?? '' } : undefined,
    fields: e.fields.slice(0, LIMITS.embedFields).map((f) => ({
      ...f,
      name: clip(f.name, LIMITS.embedFieldName) ?? '',
      value: clip(f.value, LIMITS.embedFieldValue) ?? '',
    })),
  }));
  let budget = LIMITS.embedTotal;
  for (const e of embeds) {
    const count = embedCharCount(e);
    if (count > budget && e.description) {
      e.description = clip(e.description, Math.max(1, e.description.length - (count - budget)));
    }
    budget -= Math.min(budget, embedCharCount(e));
  }
  return { ...payload, content: clip(payload.content, LIMITS.messageContent) ?? '', embeds };
}

const CUSTOM_EMOJI = /^<?(a)?:?([\w~]{2,32}):(\d{15,21})>?$/;
export function parseEmoji(input: string | undefined): { id?: string; name?: string; animated?: boolean } | undefined {
  if (!input) return undefined;
  const m = CUSTOM_EMOJI.exec(input.trim());
  if (m) return { id: m[3], name: m[2], animated: Boolean(m[1]) };
  return { name: input.trim() };
}

const STYLE_NUMBER = { primary: 1, secondary: 2, success: 3, danger: 4 } as const;

/** Discord API message body (subset we send). */
export interface DiscordMessageBody {
  content?: string;
  embeds?: Record<string, unknown>[];
  components?: Record<string, unknown>[];
  allowed_mentions?: { parse?: ('users' | 'roles' | 'everyone')[]; users?: string[]; roles?: string[] };
}

export function embedToDiscord(e: Embed, now = new Date()): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  if (e.title) out.title = e.title;
  if (e.description) out.description = e.description;
  if (e.url) out.url = e.url;
  if (e.color !== undefined) out.color = e.color;
  if (e.timestamp) out.timestamp = now.toISOString();
  if (e.author) out.author = { name: e.author.name, url: e.author.url, icon_url: e.author.iconUrl };
  if (e.footer) out.footer = { text: e.footer.text, icon_url: e.footer.iconUrl };
  if (e.thumbnailUrl) out.thumbnail = { url: e.thumbnailUrl };
  if (e.imageUrl) out.image = { url: e.imageUrl };
  if (e.fields.length) out.fields = e.fields.map((f) => ({ name: f.name, value: f.value, inline: f.inline }));
  return out;
}

/**
 * Convert to Discord JSON. `customId` builds the custom_id for interactive components (`path` is
 * "row.index"); when it returns null the component is dropped (previews/exports).
 */
export function toDiscordMessage(
  payload: MessagePayload,
  customId: (component: MessageButton | MessageSelect, path: string) => string | null,
  now = new Date(),
): DiscordMessageBody {
  const components = payload.rows
    .map((row, r) => ({
      type: 1,
      components: row.components.flatMap((c, i): Record<string, unknown>[] => {
        if (c.type === 'select') {
          const id = customId(c, `${r}.${i}`);
          if (!id) return [];
          return [
            {
              type: 3,
              custom_id: id,
              placeholder: c.placeholder,
              min_values: c.minValues,
              max_values: Math.min(c.maxValues, c.options.length),
              options: c.options.map((o) => ({
                label: o.label,
                value: o.roleId,
                description: o.description,
                emoji: parseEmoji(o.emoji),
              })),
            },
          ];
        }
        if (c.action.kind === 'link') {
          return [{ type: 2, style: 5, label: c.label, emoji: parseEmoji(c.emoji), url: c.action.url, disabled: c.disabled }];
        }
        const id = customId(c, `${r}.${i}`);
        if (!id) return [];
        return [{ type: 2, style: STYLE_NUMBER[c.style], label: c.label, emoji: parseEmoji(c.emoji), custom_id: id, disabled: c.disabled }];
      }),
    }))
    .filter((row) => row.components.length > 0);
  return {
    content: payload.content || undefined,
    embeds: payload.embeds.map((e) => embedToDiscord(e, now)),
    components,
    allowed_mentions: { parse: [] },
  };
}

/** Import Discord-style JSON (e.g. exported from other embed tools). Unknown fields are ignored. */
export function fromDiscordJson(json: unknown): MessagePayload {
  const src = (json && typeof json === 'object' ? json : {}) as Record<string, unknown>;
  const embedsIn = Array.isArray(src.embeds) ? (src.embeds as Record<string, any>[]) : [];
  const embeds: Embed[] = embedsIn.slice(0, LIMITS.embedsPerMessage).map((e) => ({
    title: typeof e.title === 'string' ? e.title : undefined,
    description: typeof e.description === 'string' ? e.description : undefined,
    url: typeof e.url === 'string' ? e.url : undefined,
    color: typeof e.color === 'number' ? e.color : undefined,
    timestamp: e.timestamp ? true : undefined,
    author: e.author?.name ? { name: String(e.author.name), url: e.author.url, iconUrl: e.author.icon_url } : undefined,
    footer: e.footer?.text ? { text: String(e.footer.text), iconUrl: e.footer.icon_url } : undefined,
    thumbnailUrl: e.thumbnail?.url,
    imageUrl: e.image?.url,
    fields: Array.isArray(e.fields)
      ? e.fields.slice(0, 25).map((f: any) => ({ name: String(f.name ?? ''), value: String(f.value ?? ''), inline: Boolean(f.inline) }))
      : [],
  }));
  const rows: MessagePayload['rows'] = [];
  if (Array.isArray(src.components)) {
    for (const row of src.components as any[]) {
      const links = (Array.isArray(row?.components) ? row.components : []).filter((c: any) => c?.type === 2 && c.style === 5 && c.url);
      if (links.length) {
        rows.push({
          components: links.slice(0, 5).map((c: any) => ({
            type: 'button' as const,
            label: c.label,
            emoji: typeof c.emoji?.name === 'string' ? c.emoji.name : undefined,
            style: 'secondary' as const,
            action: { kind: 'link' as const, url: String(c.url) },
          })),
        });
      }
    }
  }
  return messagePayloadSchema.parse({ content: typeof src.content === 'string' ? src.content : '', embeds, rows });
}

export const emptyMessage = (): MessagePayload => ({ content: '', embeds: [], rows: [] });
