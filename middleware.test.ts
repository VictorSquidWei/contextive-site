import { createHash } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import middleware, { authorized, config } from './middleware';

// Test-only credentials; the real ones are never in the repo.
const CREDS = 'test-user:test-pass';
const HASH = createHash('sha256').update(CREDS).digest('hex');
const basic = (s: string) => 'Basic ' + btoa(s);

describe('predict Basic Auth gate', () => {
  const prev = process.env.PREDICT_GATE_SHA256;
  beforeAll(() => {
    process.env.PREDICT_GATE_SHA256 = HASH;
  });
  afterAll(() => {
    if (prev === undefined) delete process.env.PREDICT_GATE_SHA256;
    else process.env.PREDICT_GATE_SHA256 = prev;
  });

  it('covers /predict and its subpaths only', () => {
    expect(config.matcher).toEqual(['/predict', '/predict/:path*']);
  });
  it('accepts the right credentials', async () => {
    expect(await authorized(basic(CREDS), HASH)).toBe(true);
  });
  it('rejects wrong, missing or malformed credentials', async () => {
    for (const h of [null, '', 'Bearer x', basic('test-user:wrong'), basic('TEST-USER:test-pass'), basic('test-user'), 'Basic %%%'])
      expect(await authorized(h, HASH)).toBe(false);
  });
  it('answers 401 with a Basic challenge and no caching', async () => {
    const r = await middleware(new Request('https://contextive.info/predict'));
    expect(r.status).toBe(401);
    expect(r.headers.get('WWW-Authenticate')).toMatch(/^Basic realm=/);
    expect(r.headers.get('Cache-Control')).toBe('no-store');
  });
  it('lets the right credentials through (via PREDICT_GATE_SHA256)', async () => {
    const r = await middleware(new Request('https://contextive.info/predict', { headers: { authorization: basic(CREDS) } }));
    expect(r.status).not.toBe(401);
  });
});
