import type { CardConfig } from '@forge/shared';
import { Resvg } from '@resvg/resvg-js';
import { existsSync } from 'node:fs';
import { safeFetch } from '../core/safe-fetch';
import type { Core } from '../types';

/**
 * Welcome and rank cards are built as SVG (easy to template, fonts and layout under our control)
 * and rasterized with resvg. Usernames are escaped and clipped; images are embedded as data URIs
 * that the server itself downloaded from Discord's CDN only.
 */
export const escapeXml = (s: string): string =>
  s.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&apos;');

const FONTS: Record<CardConfig['font'], string> = {
  sans: "'DejaVu Sans', 'Segoe UI', 'Noto Sans', Arial, sans-serif",
  serif: "'DejaVu Serif', Georgia, 'Noto Serif', serif",
  mono: "'DejaVu Sans Mono', Consolas, 'Noto Sans Mono', monospace",
};

/** Fit text into a width by shrinking the font, then clipping with an ellipsis (approximate metrics). */
export function fitText(text: string, maxWidth: number, maxSize: number, minSize: number, factor = 0.58): { text: string; size: number } {
  const chars = [...text];
  let size = maxSize;
  while (size > minSize && chars.length * size * factor > maxWidth) size -= 2;
  const maxChars = Math.floor(maxWidth / (size * factor));
  return { text: chars.length > maxChars ? `${chars.slice(0, Math.max(1, maxChars - 1)).join('')}…` : text, size };
}

function initials(name: string): string {
  return escapeXml([...name.trim()][0]?.toUpperCase() ?? '?');
}

export interface WelcomeCardData {
  title: string;
  subtitle: string;
  displayName: string;
  avatar: string | null;
  background: string | null;
}

export function welcomeCardSvg(cfg: CardConfig, d: WelcomeCardData): string {
  const W = 1024;
  const H = 360;
  const font = FONTS[cfg.font];
  const centered = cfg.layout === 'center';
  const avatarR = centered ? 78 : 112;
  const ax = centered ? W / 2 : 182;
  const ay = centered ? 118 : H / 2;
  const textX = centered ? W / 2 : 336;
  const textW = centered ? W - 120 : W - textX - 56;
  const title = fitText(d.title, textW, centered ? 46 : 52, 26);
  const subtitle = fitText(d.subtitle, textW, 26, 18);
  const anchor = centered ? 'middle' : 'start';
  const titleY = centered ? 258 : 168;
  const avatarShape =
    cfg.avatarShape === 'circle'
      ? `<circle cx="${ax}" cy="${ay}" r="${avatarR}"/>`
      : `<rect x="${ax - avatarR}" y="${ay - avatarR}" width="${avatarR * 2}" height="${avatarR * 2}" rx="${avatarR * 0.28}"/>`;
  const ring =
    cfg.avatarShape === 'circle'
      ? `<circle cx="${ax}" cy="${ay}" r="${avatarR + 7}" fill="none" stroke="${cfg.accentColor}" stroke-width="5"/>`
      : `<rect x="${ax - avatarR - 7}" y="${ay - avatarR - 7}" width="${avatarR * 2 + 14}" height="${avatarR * 2 + 14}" rx="${avatarR * 0.32}" fill="none" stroke="${cfg.accentColor}" stroke-width="5"/>`;
  const bg =
    cfg.background.type === 'image' && d.background
      ? `<image href="${d.background}" x="0" y="0" width="${W}" height="${H}" preserveAspectRatio="xMidYMid slice"/><rect width="${W}" height="${H}" fill="#000" opacity="${cfg.background.overlayOpacity}"/>`
      : cfg.background.type === 'solid'
        ? `<rect width="${W}" height="${H}" fill="${cfg.background.color1}"/>`
        : `<rect width="${W}" height="${H}" fill="url(#bg)"/>`;
  const avatar = d.avatar
    ? `<image href="${d.avatar}" x="${ax - avatarR}" y="${ay - avatarR}" width="${avatarR * 2}" height="${avatarR * 2}" clip-path="url(#av)" preserveAspectRatio="xMidYMid slice"/>`
    : `<g clip-path="url(#av)"><rect x="${ax - avatarR}" y="${ay - avatarR}" width="${avatarR * 2}" height="${avatarR * 2}" fill="${cfg.accentColor}"/></g><text x="${ax}" y="${ay + avatarR * 0.35}" text-anchor="middle" font-family="${font}" font-size="${avatarR}" font-weight="700" fill="${cfg.background.color1}">${initials(d.displayName)}</text>`;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">
<defs>
<linearGradient id="bg" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="${cfg.background.color1}"/><stop offset="1" stop-color="${cfg.background.color2}"/></linearGradient>
<clipPath id="card"><rect width="${W}" height="${H}" rx="28"/></clipPath>
<clipPath id="av">${avatarShape}</clipPath>
</defs>
<g clip-path="url(#card)">${bg}
<path d="M${W - 260} 0 L${W} 0 L${W} ${H} L${W - 120} ${H} Z" fill="${cfg.accentColor}" opacity="0.07"/>
<path d="M${W - 150} 0 L${W} 0 L${W} ${H * 0.62} Z" fill="${cfg.accentColor}" opacity="0.08"/>
<rect x="0" y="${H - 8}" width="${W}" height="8" fill="${cfg.accentColor}" opacity="0.9"/>
</g>
${ring}${avatar}
<text x="${textX}" y="${titleY}" text-anchor="${anchor}" font-family="${font}" font-size="${title.size}" font-weight="700" fill="${cfg.textColor}">${escapeXml(title.text)}</text>
<rect x="${centered ? W / 2 - 40 : textX}" y="${titleY + 22}" width="80" height="5" rx="2.5" fill="${cfg.accentColor}"/>
<text x="${textX}" y="${titleY + 72}" text-anchor="${anchor}" font-family="${font}" font-size="${subtitle.size}" fill="${cfg.mutedColor}">${escapeXml(subtitle.text)}</text>
</svg>`;
}

export interface RankCardData {
  displayName: string;
  avatar: string | null;
  level: number;
  rank: number | null;
  xpInLevel: number;
  xpForLevel: number;
  totalXp: number;
  accent: string;
  color1: string;
  color2: string;
}

export function rankCardSvg(d: RankCardData): string {
  const W = 1024;
  const H = 300;
  const font = FONTS.sans;
  const name = fitText(d.displayName, 470, 40, 24);
  const pct = d.xpForLevel > 0 ? Math.max(0, Math.min(1, d.xpInLevel / d.xpForLevel)) : 0;
  const barW = 690;
  const fmt = (n: number) => n.toLocaleString('en-US');
  const avatar = d.avatar
    ? `<image href="${d.avatar}" x="55" y="55" width="190" height="190" clip-path="url(#av)" preserveAspectRatio="xMidYMid slice"/>`
    : `<g clip-path="url(#av)"><rect x="55" y="55" width="190" height="190" fill="${d.accent}"/></g><text x="150" y="182" text-anchor="middle" font-family="${font}" font-size="96" font-weight="700" fill="${d.color1}">${initials(d.displayName)}</text>`;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">
<defs>
<linearGradient id="bg" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="${d.color1}"/><stop offset="1" stop-color="${d.color2}"/></linearGradient>
<clipPath id="card"><rect width="${W}" height="${H}" rx="26"/></clipPath>
<clipPath id="av"><circle cx="150" cy="150" r="95"/></clipPath>
<clipPath id="bar"><rect x="290" y="172" width="${barW}" height="34" rx="17"/></clipPath>
</defs>
<g clip-path="url(#card)"><rect width="${W}" height="${H}" fill="url(#bg)"/><path d="M${W - 220} 0 L${W} 0 L${W} ${H} L${W - 90} ${H} Z" fill="${d.accent}" opacity="0.07"/></g>
<circle cx="150" cy="150" r="101" fill="none" stroke="${d.accent}" stroke-width="5"/>${avatar}
<text x="290" y="130" font-family="${font}" font-size="${name.size}" font-weight="700" fill="#F4F1E8">${escapeXml(name.text)}</text>
<text x="980" y="130" text-anchor="end" font-family="${font}" font-size="24" fill="#B9C2A8">${d.rank ? `RANK <tspan font-size="40" font-weight="700" fill="#F4F1E8">#${d.rank}</tspan>  ` : ''}LEVEL <tspan font-size="40" font-weight="700" fill="${d.accent}">${d.level}</tspan></text>
<rect x="290" y="172" width="${barW}" height="34" rx="17" fill="#000" opacity="0.35"/>
<g clip-path="url(#bar)"><rect x="290" y="172" width="${Math.round(barW * pct)}" height="34" fill="${d.accent}"/></g>
<text x="980" y="244" text-anchor="end" font-family="${font}" font-size="22" fill="#B9C2A8">${fmt(d.xpInLevel)} / ${fmt(d.xpForLevel)} XP · total ${fmt(d.totalXp)}</text>
</svg>`;
}

// resvg's automatic system-font discovery finds nothing in slim Linux containers, so the usual
// font directories are passed explicitly (the Docker image installs fonts-dejavu-core).
const FONT_DIRS = ['/usr/share/fonts', '/usr/local/share/fonts'].filter((dir) => existsSync(dir));
export const CARD_FONT_OPTIONS = { loadSystemFonts: true, fontDirs: FONT_DIRS, defaultFontFamily: 'DejaVu Sans' };

export function rasterize(svg: string): Buffer {
  const resvg = new Resvg(svg, { fitTo: { mode: 'original' }, font: CARD_FONT_OPTIONS });
  return Buffer.from(resvg.render().asPng());
}

/** Download an image from Discord's CDN only (fixed hosts), as a data URI. */
export async function fetchImageDataUri(core: Core, url: string | null | undefined): Promise<string | null> {
  if (!url) return null;
  try {
    const cdn = new URL(core.config.discordCdnBase);
    const res = await safeFetch(url, { allowedHosts: [cdn.host, 'cdn.discordapp.com', 'media.discordapp.net'], allowHttp: cdn.protocol === 'http:', maxBytes: 4 * 1024 * 1024, timeoutMs: 8000 });
    if (res.status !== 200) return null;
    const type = res.headers.get('content-type') ?? 'image/png';
    if (!/^image\/(png|jpeg|gif|webp)$/.test(type.split(';')[0]!)) return null;
    return `data:${type.split(';')[0]};base64,${res.body.toString('base64')}`;
  } catch {
    return null;
  }
}
