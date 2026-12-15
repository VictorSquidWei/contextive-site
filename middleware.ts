// Vercel Routing Middleware: HTTP Basic Auth in front of /predict (private preview).
// Runs at the edge before the SPA's index.html is served, so the page never loads
// without credentials. Only a SHA-256 of "user:pass" is stored, never the password.
// Rotate by setting PREDICT_GATE_SHA256 in Vercel (hex sha256 of "user:pass").
import { next } from '@vercel/functions';

export const config = { matcher: ['/predict', '/predict/:path*'] };

const DEFAULT_SHA256 = 'f4e86b35b21254af5a94a5ff96820273a2c1bd54e529e8c1a77ab4e6bedad745';
const REALM = 'Contextive predict';

async function sha256Hex(s: string): Promise<string> {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/** Constant-time compare of two equal-length hex digests. */
function sameDigest(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
}

/** True if the Authorization header carries the right Basic credentials. */
export async function authorized(header: string | null, expectedSha256: string): Promise<boolean> {
  if (!header || !/^basic /i.test(header)) return false;
  let decoded: string;
  try {
    decoded = new TextDecoder().decode(Uint8Array.from(atob(header.slice(6).trim()), (c) => c.charCodeAt(0)));
  } catch {
    return false;
  }
  if (!decoded.includes(':')) return false;
  return sameDigest(await sha256Hex(decoded), expectedSha256.toLowerCase());
}

export default async function middleware(request: Request): Promise<Response> {
  const expected = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.PREDICT_GATE_SHA256 || DEFAULT_SHA256;
  if (await authorized(request.headers.get('authorization'), expected)) return next({ headers: { 'Cache-Control': 'private, no-store' } });
  return new Response('Authentication required.', {
    status: 401,
    headers: {
      'WWW-Authenticate': `Basic realm="${REALM}", charset="UTF-8"`,
      'Cache-Control': 'no-store',
      'Content-Type': 'text/plain; charset=utf-8',
    },
  });
}
