/**
 * Outbound HTTP with SSRF protection. Only fixed, allowlisted hosts can be contacted (Discord CDN,
 * GitHub, configured blocklist feeds); user-supplied URLs are never fetched. Redirects are only
 * followed to allowlisted hosts, and responses are size- and time-limited.
 */
export class SafeFetchError extends Error {
  constructor(
    message: string,
    readonly status?: number,
  ) {
    super(message);
  }
}

export interface SafeFetchOptions {
  allowedHosts: readonly string[];
  /** Allow plain http (tests / sandbox only). */
  allowHttp?: boolean;
  timeoutMs?: number;
  maxBytes?: number;
  headers?: Record<string, string>;
  method?: 'GET' | 'HEAD';
}

export interface SafeResponse {
  status: number;
  headers: Headers;
  body: Buffer;
  url: string;
}

export async function safeFetch(rawUrl: string, opts: SafeFetchOptions): Promise<SafeResponse> {
  let url = new URL(rawUrl);
  const deadline = AbortSignal.timeout(opts.timeoutMs ?? 10_000);
  for (let hop = 0; hop <= 3; hop++) {
    const protocolOk = url.protocol === 'https:' || (opts.allowHttp && url.protocol === 'http:');
    if (!protocolOk) throw new SafeFetchError(`Blocked protocol ${url.protocol}`);
    if (!opts.allowedHosts.includes(url.host)) throw new SafeFetchError(`Blocked host ${url.host}`);
    if (url.username || url.password) throw new SafeFetchError('Credentials in URL are not allowed');

    const res = await fetch(url, {
      method: opts.method ?? 'GET',
      headers: { 'user-agent': 'ForgeSentinel (+https://github.com/forge-sentinel)', ...opts.headers },
      redirect: 'manual',
      signal: deadline,
    });
    if (res.status >= 300 && res.status < 400 && res.headers.get('location')) {
      url = new URL(res.headers.get('location')!, url);
      continue;
    }
    const max = opts.maxBytes ?? 5 * 1024 * 1024;
    const declared = Number(res.headers.get('content-length') ?? 0);
    if (declared > max) throw new SafeFetchError(`Response too large (${declared} bytes)`, res.status);
    const chunks: Buffer[] = [];
    let size = 0;
    if (res.body) {
      for await (const chunk of res.body as unknown as AsyncIterable<Uint8Array>) {
        size += chunk.byteLength;
        if (size > max) throw new SafeFetchError(`Response exceeded ${max} bytes`, res.status);
        chunks.push(Buffer.from(chunk));
      }
    }
    return { status: res.status, headers: res.headers, body: Buffer.concat(chunks), url: url.toString() };
  }
  throw new SafeFetchError('Too many redirects');
}
