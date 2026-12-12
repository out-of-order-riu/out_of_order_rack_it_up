import { mkdtemp, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  createLimiter,
  hasVerifyMeta,
  initToken,
  isDestructive,
  isInScope,
  loadToken,
  verifyTarget,
  writeAuditLog,
  type FetchText,
} from '../src/engine/scope.js';

const TOKEN = 'abc123';
const never: FetchText = () => Promise.reject(new Error('network must not be used'));

describe('verifyTarget', () => {
  it('allows local hosts without any network call', async () => {
    for (const u of ['http://localhost:5173', 'http://127.0.0.1:3000/x', 'http://[::1]:8080']) {
      const r = await verifyTarget(u, undefined, never);
      expect(r.allowed).toBe(true);
      expect(r.method).toBe('localhost');
    }
  });

  it('refuses a public site with no token', async () => {
    const r = await verifyTarget('https://example.com', undefined, never);
    expect(r.allowed).toBe(false);
    expect(r.reason).toMatch(/outoforder init/);
  });

  it('refuses lookalike hosts', async () => {
    const r = await verifyTarget('http://localhost.evil.com', TOKEN, () =>
      Promise.resolve({ ok: false, text: '' }),
    );
    expect(r.allowed).toBe(false);
  });

  it('accepts the .well-known token', async () => {
    const f: FetchText = (u) =>
      Promise.resolve(u.endsWith('/.well-known/outoforder.txt') ? { ok: true, text: TOKEN + '\n' } : { ok: false, text: '' });
    const r = await verifyTarget('https://shop.test/app', TOKEN, f);
    expect(r).toMatchObject({ allowed: true, method: 'well-known', origin: 'https://shop.test' });
  });

  it('accepts the meta tag', async () => {
    const f: FetchText = (u) =>
      Promise.resolve(
        u.includes('.well-known')
          ? { ok: false, text: '' }
          : { ok: true, text: `<head><meta content="${TOKEN}" name="outoforder-verify"></head>` },
      );
    const r = await verifyTarget('https://shop.test/', TOKEN, f);
    expect(r).toMatchObject({ allowed: true, method: 'meta-tag' });
  });

  it('refuses a wrong token and non-http protocols', async () => {
    const f: FetchText = () => Promise.resolve({ ok: true, text: 'other-token' });
    expect((await verifyTarget('https://shop.test', TOKEN, f)).allowed).toBe(false);
    expect((await verifyTarget('file:///etc/passwd', TOKEN, never)).allowed).toBe(false);
    expect((await verifyTarget('not a url', TOKEN, never)).allowed).toBe(false);
  });

  it('refuses when the network fails', async () => {
    expect((await verifyTarget('https://shop.test', TOKEN, never)).allowed).toBe(false);
  });
});

describe('hasVerifyMeta', () => {
  it('requires the exact token', () => {
    expect(hasVerifyMeta('<meta name="outoforder-verify" content="abc123">', 'abc123')).toBe(true);
    expect(hasVerifyMeta('<meta name="outoforder-verify" content="abc1234">', 'abc123')).toBe(false);
    expect(hasVerifyMeta('<meta name="other" content="abc123">', 'abc123')).toBe(false);
  });
});

describe('isInScope / isDestructive', () => {
  it('locks to the verified origin', () => {
    expect(isInScope('http://localhost:5173/api/x', 'http://localhost:5173')).toBe(true);
    expect(isInScope('http://localhost:5174/api/x', 'http://localhost:5173')).toBe(false);
    expect(isInScope('https://cdn.example.com/a.js', 'http://localhost:5173')).toBe(false);
    expect(isInScope('garbage', 'http://localhost:5173')).toBe(false);
  });

  it('flags destructive controls', () => {
    for (const t of ['Logout', 'Sign out', 'Delete account', 'Remove account', 'Unsubscribe']) {
      expect(isDestructive(t)).toBe(true);
    }
    for (const t of ['Cancel subscription', 'Deactivate', 'Close account', 'Log out', 'Remove all']) {
      expect(isDestructive(t)).toBe(true);
    }
    expect(isDestructive('Pay now')).toBe(false);
    expect(isDestructive('Create demo order')).toBe(false);
  });
});

describe('createLimiter', () => {
  it('allows one duplicate per action', () => {
    const l = createLimiter();
    expect(l.tryDuplicate('pay')).toBe(true);
    expect(l.tryDuplicate('pay')).toBe(false);
    expect(l.tryDuplicate('other')).toBe(true);
  });

  it('caps extra requests per second and recovers', () => {
    let t = 0;
    const l = createLimiter({ maxExtraPerSecond: 5, now: () => t });
    for (let i = 0; i < 5; i += 1) expect(l.tryExtraRequest()).toBe(true);
    expect(l.tryExtraRequest()).toBe(false);
    t = 1001;
    expect(l.tryExtraRequest()).toBe(true);
  });
});

describe('token and audit log', () => {
  it('initToken is idempotent', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'ooo-'));
    expect(await loadToken(dir)).toBeUndefined();
    const a = await initToken(dir);
    const b = await initToken(dir);
    expect(a.created).toBe(true);
    expect(b.created).toBe(false);
    expect(b.token).toBe(a.token);
    expect(a.token).toMatch(/^[0-9a-f]{32}$/);
  });

  it('writes the audit log', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'ooo-'));
    const p = join(dir, 'runs', 'scope.json');
    await writeAuditLog(p, {
      target: 'http://localhost:1',
      origin: 'http://localhost:1',
      method: 'localhost',
      reason: 'x',
      verifiedAt: '2026-01-01T00:00:00.000Z',
      limits: { maxExtraPerSecond: 5, maxDuplicatesPerAction: 1, allowDestructive: false },
    });
    expect((JSON.parse(await readFile(p, 'utf8')) as { method: string }).method).toBe('localhost');
  });
});

describe('hasVerifyMeta attribute boundary', () => {
  it('ignores data-content lookalikes', () => {
    expect(hasVerifyMeta('<meta name="outoforder-verify" data-content="abc">', 'abc')).toBe(false);
    expect(hasVerifyMeta('<meta name="outoforder-verify" content="abc">', 'abc')).toBe(true);
  });
});
