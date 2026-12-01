/** Self-contained, escaped HTML transcript (served with a sandboxed CSP; no scripts). */
export interface TranscriptMessage {
  id: string;
  authorId: string;
  authorName: string;
  bot: boolean;
  at: string;
  content: string;
  attachments: { name: string; url: string; size: number }[];
  embeds: { title?: string; description?: string }[];
}

export interface TranscriptMeta {
  guildName: string;
  ticketNumber: number;
  category: string;
  openerTag: string;
  openedAt: string;
  closedAt: string;
  closedBy: string;
  reason: string | null;
}

export const escapeHtml = (s: string): string =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');

export function renderTranscriptHtml(meta: TranscriptMeta, messages: TranscriptMessage[]): string {
  const rows = messages
    .map((m) => {
      const attachments = m.attachments
        .map((a) => `<li><a href="${escapeHtml(a.url)}" rel="noopener noreferrer nofollow" target="_blank">${escapeHtml(a.name)}</a> (${Math.ceil(a.size / 1024)} KB)</li>`)
        .join('');
      const embeds = m.embeds
        .map((e) => `<div class="embed">${e.title ? `<strong>${escapeHtml(e.title)}</strong><br>` : ''}${escapeHtml(e.description ?? '').replace(/\n/g, '<br>')}</div>`)
        .join('');
      return `<article class="msg${m.bot ? ' bot' : ''}"><header><span class="author">${escapeHtml(m.authorName)}</span> <span class="id">${escapeHtml(m.authorId)}</span> <time>${escapeHtml(m.at)}</time></header><div class="content">${escapeHtml(m.content).replace(/\n/g, '<br>')}</div>${embeds}${attachments ? `<ul class="att">${attachments}</ul>` : ''}</article>`;
    })
    .join('\n');
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex">
<title>Ticket #${meta.ticketNumber} · ${escapeHtml(meta.guildName)}</title>
<style>
:root{color-scheme:light dark;--bg:#f6f5f1;--fg:#1c1f19;--muted:#5f6656;--card:#fff;--line:#e2e0d8;--accent:#9a7531}
@media (prefers-color-scheme:dark){:root{--bg:#181b16;--fg:#ecebe4;--muted:#a3ab95;--card:#20241d;--line:#2f352a;--accent:#d4a853}}
body{margin:0;background:var(--bg);color:var(--fg);font:15px/1.5 system-ui,sans-serif}
main{max-width:860px;margin:0 auto;padding:24px 16px}
h1{font-size:20px;margin:0 0 4px} .meta{color:var(--muted);font-size:13px;margin-bottom:20px}
.msg{background:var(--card);border:1px solid var(--line);border-radius:10px;padding:10px 14px;margin:8px 0}
.msg.bot{border-left:3px solid var(--accent)} header{font-size:13px;color:var(--muted)} .author{color:var(--fg);font-weight:600}
.content{white-space:normal;word-wrap:break-word;margin-top:4px} .embed{border-left:3px solid var(--line);padding:4px 10px;margin-top:6px;font-size:14px}
a{color:var(--accent)} .att{margin:6px 0 0;padding-left:18px;font-size:13px}
</style></head><body><main>
<h1>Ticket #${meta.ticketNumber} · ${escapeHtml(meta.category)}</h1>
<div class="meta">${escapeHtml(meta.guildName)} · opened by ${escapeHtml(meta.openerTag)} on ${escapeHtml(meta.openedAt)} · closed ${escapeHtml(meta.closedAt)} by ${escapeHtml(meta.closedBy)}${meta.reason ? ` · reason: ${escapeHtml(meta.reason)}` : ''} · ${messages.length} messages</div>
${rows}
</main></body></html>`;
}
