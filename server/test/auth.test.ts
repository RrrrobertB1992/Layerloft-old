import type { AuthStatus } from '@layerloft/shared';
import type { FastifyInstance, LightMyRequestResponse } from 'fastify';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { buildServer } from '../src/app.js';
import {
  LoginLimiter,
  createSession,
  deleteSession,
  findSession,
  hashPassword,
  readCookie,
  resetOwnerPassword,
  storedPassword,
  verifyPassword,
} from '../src/auth/owner.js';
import { openDatabase, type Db } from '../src/db/database.js';

const REMOTE = '192.168.1.20';
const PASSWORD = 'correct horse battery';

let db: Db;
let app: FastifyInstance;

beforeEach(() => {
  db = openDatabase(':memory:');
  app = buildServer({ db });
});

afterEach(async () => {
  await app.close();
});

function call(
  method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE',
  url: string,
  options: { from?: string; cookie?: string; payload?: object } = {},
): Promise<LightMyRequestResponse> {
  return app.inject({
    method,
    url,
    remoteAddress: options.from ?? '127.0.0.1',
    ...(options.cookie === undefined ? {} : { headers: { cookie: options.cookie } }),
    ...(options.payload === undefined ? {} : { payload: options.payload }),
  });
}

/** The `name=value` part of the cookie a response sets. */
function cookieOf(response: LightMyRequestResponse): string {
  const header = response.headers['set-cookie'];
  const value = Array.isArray(header) ? header[0] : header;
  return (value ?? '').split(';')[0] ?? '';
}

async function setUp(): Promise<string> {
  const response = await call('POST', '/api/auth/setup', { payload: { password: PASSWORD } });
  expect(response.statusCode).toBe(200);
  return cookieOf(response);
}

describe('before a password is set', () => {
  it('lets the computer that runs the server change things, and turns others away', async () => {
    const local = await call('POST', '/api/tags', { payload: { name: 'boats' } });
    expect(local.statusCode).toBe(201);

    const remote = await call('POST', '/api/tags', { from: REMOTE, payload: { name: 'cars' } });
    expect(remote.statusCode).toBe(403);
    expect(remote.json()).toEqual({
      error: 'Set a password on the computer that runs Layerloft before making changes.',
    });
  });

  it('shows the library to everyone', async () => {
    for (const url of ['/api/tags', '/api/models', '/api/folders', '/api/settings', '/api/auth']) {
      expect((await call('GET', url, { from: REMOTE })).statusCode).toBe(200);
    }
  });

  it('says who may set a password', async () => {
    expect((await call('GET', '/api/auth')).json<AuthStatus>()).toEqual({
      configured: false,
      signedIn: false,
      canChange: true,
      canSetUp: true,
    });
    expect((await call('GET', '/api/auth', { from: REMOTE })).json<AuthStatus>()).toEqual({
      configured: false,
      signedIn: false,
      canChange: false,
      canSetUp: false,
    });
  });
});

describe('setting the password', () => {
  it('works from the server computer, logs in, and keeps only a hash', async () => {
    const response = await call('POST', '/api/auth/setup', { payload: { password: PASSWORD } });

    expect(response.statusCode).toBe(200);
    expect(response.json<AuthStatus>()).toEqual({
      configured: true,
      signedIn: true,
      canChange: true,
      canSetUp: false,
    });
    const cookie = response.headers['set-cookie'] as string;
    expect(cookie).toMatch(/^layerloft_session=[\w-]{40,};/);
    expect(cookie).toContain('HttpOnly');
    expect(cookie).toContain('SameSite=Strict');
    expect(cookie).toContain(`Max-Age=${30 * 24 * 60 * 60}`);
    const stored = storedPassword(db) ?? '';
    expect(stored).toMatch(/^scrypt:/);
    expect(stored).not.toContain(PASSWORD);
    // Only a hash of the cookie secret is stored.
    const secret = (cookie.split(';')[0] ?? '').split('=')[1] ?? '';
    const rows = db.prepare('SELECT token_hash FROM sessions').all() as { token_hash: string }[];
    expect(rows).toHaveLength(1);
    expect(rows[0]?.token_hash).not.toContain(secret);
  });

  it('is refused from another computer, when too short, and when a password exists', async () => {
    const remote = await call('POST', '/api/auth/setup', {
      from: REMOTE,
      payload: { password: PASSWORD },
    });
    expect(remote.statusCode).toBe(403);
    expect(storedPassword(db)).toBeNull();

    const short = await call('POST', '/api/auth/setup', { payload: { password: 'short' } });
    expect(short.statusCode).toBe(400);
    expect(short.json()).toEqual({ error: 'The password needs at least 8 characters.' });

    const tooLong = await call('POST', '/api/auth/setup', {
      payload: { password: 'x'.repeat(201) },
    });
    expect(tooLong.statusCode).toBe(400);

    await setUp();
    const again = await call('POST', '/api/auth/setup', {
      payload: { password: 'another password' },
    });
    expect(again.statusCode).toBe(409);
  });
});

describe('after a password is set', () => {
  it('makes everything read-only until someone signs in', async () => {
    const cookie = await setUp();
    const changes: [Parameters<typeof call>[0], string, object?][] = [
      ['POST', '/api/scan'],
      ['POST', '/api/tags', { name: 'boats' }],
      ['PATCH', '/api/tags/1', { name: 'x' }],
      ['DELETE', '/api/tags/1'],
      ['PUT', '/api/models/1/notes', { notes: 'hi' }],
      ['POST', '/api/folders', { path: '/tmp' }],
      ['PATCH', '/api/folders/1', { recursive: false }],
      ['DELETE', '/api/folders/1'],
      ['PUT', '/api/settings', { thumbnailMaxMb: 20 }],
    ];

    for (const [method, url, payload] of changes) {
      for (const from of ['127.0.0.1', REMOTE]) {
        const response = await call(method, url, { from, ...(payload ? { payload } : {}) });
        expect(response.statusCode, `${method} ${url} from ${from}`).toBe(401);
        expect(response.json()).toEqual({ error: 'Sign in to make changes.' });
      }
    }
    // With the login the same requests get past the check (404 here: nothing to change).
    const signedIn = await call('DELETE', '/api/tags/1', { from: REMOTE, cookie });
    expect(signedIn.statusCode).toBe(404);
    const created = await call('POST', '/api/tags', {
      from: REMOTE,
      cookie,
      payload: { name: 'boats' },
    });
    expect(created.statusCode).toBe(201);
  });

  it('still lets everyone look', async () => {
    await call('POST', '/api/tags', { payload: { name: 'boats' } });
    await setUp();

    for (const url of ['/api/tags', '/api/models', '/api/folders', '/api/notes', '/api/settings']) {
      expect((await call('GET', url, { from: REMOTE })).statusCode, url).toBe(200);
    }
    const tags = await call('GET', '/api/tags', { from: REMOTE });
    expect(tags.json<{ tags: { name: string }[] }>().tags.map((tag) => tag.name)).toEqual([
      'boats',
    ]);
  });

  it('keeps the folder picker for the owner, because it lists folders on the disk', async () => {
    const before = await call('GET', '/api/browse', { from: REMOTE });
    expect(before.statusCode).toBe(403);
    const cookie = await setUp();

    expect((await call('GET', '/api/browse', { from: REMOTE })).statusCode).toBe(401);
    expect((await call('GET', '/api/browse', { from: REMOTE, cookie })).statusCode).toBe(200);
  });

  it('does not accept a made-up or cleared login', async () => {
    await setUp();
    const forged = await call('POST', '/api/tags', {
      cookie: 'layerloft_session=not-a-real-secret',
      payload: { name: 'x' },
    });
    expect(forged.statusCode).toBe(401);
  });
});

describe('signing in and out', () => {
  it('signs in from any computer with the password', async () => {
    await setUp();

    const response = await call('POST', '/api/auth/login', {
      from: REMOTE,
      payload: { password: PASSWORD },
    });

    expect(response.statusCode).toBe(200);
    const cookie = cookieOf(response);
    const status = await call('GET', '/api/auth', { from: REMOTE, cookie });
    expect(status.json<AuthStatus>()).toEqual({
      configured: true,
      signedIn: true,
      canChange: true,
      canSetUp: false,
    });
    const anonymous = await call('GET', '/api/auth', { from: REMOTE });
    expect(anonymous.json<AuthStatus>()).toMatchObject({ signedIn: false, canChange: false });
  });

  it('turns a wrong password away, and does not log in', async () => {
    await setUp();

    const response = await call('POST', '/api/auth/login', { payload: { password: 'wrong one' } });

    expect(response.statusCode).toBe(401);
    expect(response.json()).toEqual({ error: 'Wrong password.' });
    expect(response.headers['set-cookie']).toBeUndefined();
  });

  it('has nothing to sign in to before a password is set', async () => {
    const response = await call('POST', '/api/auth/login', { payload: { password: PASSWORD } });
    expect(response.statusCode).toBe(409);
  });

  it('signs out, and the old cookie stops working', async () => {
    const cookie = await setUp();
    expect((await call('POST', '/api/tags', { cookie, payload: { name: 'a' } })).statusCode).toBe(
      201,
    );

    const out = await call('POST', '/api/auth/logout', { cookie });

    expect(out.statusCode).toBe(200);
    expect(out.json<AuthStatus>()).toMatchObject({ signedIn: false, canChange: false });
    expect(out.headers['set-cookie']).toContain('Max-Age=0');
    const after = await call('POST', '/api/tags', { cookie, payload: { name: 'b' } });
    expect(after.statusCode).toBe(401);
  });

  it('stops guessing after 5 wrong passwords, then lets the right one in once the wait is over', async () => {
    await setUp();
    for (let tries = 0; tries < 5; tries++) {
      const wrong = await call('POST', '/api/auth/login', {
        from: REMOTE,
        payload: { password: `wrong ${tries}` },
      });
      expect(wrong.statusCode).toBe(401);
    }

    const blocked = await call('POST', '/api/auth/login', {
      from: REMOTE,
      payload: { password: PASSWORD },
    });

    expect(blocked.statusCode).toBe(429);
    expect(Number(blocked.headers['retry-after'])).toBeGreaterThan(0);
    // Another address is not affected.
    const other = await call('POST', '/api/auth/login', { payload: { password: PASSWORD } });
    expect(other.statusCode).toBe(200);
  });
});

describe('events', () => {
  it('can be listened to without a login', async () => {
    await setUp();
    await app.listen({ host: '127.0.0.1', port: 0 });
    const address = app.server.address();
    const port = typeof address === 'object' && address !== null ? address.port : 0;
    const response = await fetch(`http://127.0.0.1:${port}/api/events`);
    expect(response.status).toBe(200);
    await response.body?.cancel();
  });
});

describe('passwords and sessions', () => {
  it('checks a password against its hash, with a different salt each time', async () => {
    const hash = await hashPassword(PASSWORD);

    expect(await verifyPassword(PASSWORD, hash)).toBe(true);
    expect(await verifyPassword('not it', hash)).toBe(false);
    expect(await verifyPassword(PASSWORD, 'garbage')).toBe(false);
    expect(await hashPassword(PASSWORD)).not.toBe(hash);
  });

  it('lets a login run out after 30 days, and makes it longer when it is used', () => {
    const start = new Date('2026-12-12T10:00:00.000Z');
    const token = createSession(db, start);

    expect(findSession(db, token, new Date('2026-12-12T10:30:00.000Z'))).toEqual({
      renewed: false,
    });
    // After an hour of use the 30 days start again.
    expect(findSession(db, token, new Date('2026-12-12T11:30:00.000Z'))).toEqual({ renewed: true });
    expect(findSession(db, token, new Date('2027-01-10T10:00:00.000Z'))).not.toBeNull();
    // 30 days without use is the end.
    expect(findSession(db, token, new Date('2027-03-01T00:00:00.000Z'))).toBeNull();
  });

  it('forgets a deleted login, and clears old ones when a new one starts', () => {
    const old = createSession(db, new Date('2026-01-01T00:00:00.000Z'));
    const fresh = createSession(db, new Date('2026-12-12T00:00:00.000Z'));

    expect(findSession(db, old, new Date('2026-12-12T00:00:00.000Z'))).toBeNull();
    expect(db.prepare('SELECT COUNT(*) AS n FROM sessions').get()).toEqual({ n: 1 });
    deleteSession(db, fresh);
    expect(findSession(db, fresh, new Date('2026-12-12T00:00:00.000Z'))).toBeNull();
  });

  it('reads one cookie out of a Cookie header', () => {
    expect(readCookie('a=1; layerloft_session=abc; b=2', 'layerloft_session')).toBe('abc');
    expect(readCookie('a=1', 'layerloft_session')).toBeNull();
    expect(readCookie(undefined, 'layerloft_session')).toBeNull();
  });

  it('forgets failures after a while', () => {
    const limiter = new LoginLimiter(3, 1000);
    limiter.failed('x', 0);
    limiter.failed('x', 100);
    limiter.failed('x', 5000); // the first two are too old to count
    expect(limiter.wait('x', 5001)).toBe(0);
    limiter.failed('x', 5100);
    limiter.failed('x', 5200);
    expect(limiter.wait('x', 5300)).toBeGreaterThan(0);
    expect(limiter.wait('x', 6300)).toBe(0);
  });
});

describe('forgetting the password', () => {
  it('removes the password and every login, so changes work from this computer again', async () => {
    const cookie = await setUp();

    resetOwnerPassword(db);

    expect(storedPassword(db)).toBeNull();
    expect(db.prepare('SELECT COUNT(*) AS n FROM sessions').get()).toEqual({ n: 0 });
    const local = await call('POST', '/api/tags', { payload: { name: 'a' } });
    expect(local.statusCode).toBe(201);
    const remote = await call('POST', '/api/tags', {
      from: REMOTE,
      cookie,
      payload: { name: 'b' },
    });
    expect(remote.statusCode).toBe(403);
  });
});
