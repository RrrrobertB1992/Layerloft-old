import { createHash, randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import type { Db } from '../db/database.js';

/** How long a login lasts without use, and how long the cookie lives. */
export const SESSION_DAYS = 30;
const SESSION_MS = SESSION_DAYS * 24 * 60 * 60 * 1000;
/** A session is made longer again when it was last renewed more than this long ago. */
const RENEW_AFTER_MS = 60 * 60 * 1000;

export const SESSION_COOKIE = 'layerloft_session';

const KEY_LENGTH = 64;
const SCRYPT = { N: 16384, r: 8, p: 1 };
const PASSWORD_KEY = 'ownerPassword';

function derive(password: string, salt: Buffer, params = SCRYPT): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    scrypt(password, salt, KEY_LENGTH, params, (error, key) =>
      error === null ? resolve(key) : reject(error),
    );
  });
}

/** A password made safe to store: scrypt with a random salt. The password itself is never kept. */
export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16);
  const key = await derive(password, salt);
  return [
    'scrypt',
    SCRYPT.N,
    SCRYPT.r,
    SCRYPT.p,
    salt.toString('base64'),
    key.toString('base64'),
  ].join(':');
}

export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const [scheme, n, r, p, salt, key] = stored.split(':');
  if (scheme !== 'scrypt' || salt === undefined || key === undefined) {
    return false;
  }
  const expected = Buffer.from(key, 'base64');
  const actual = await derive(password, Buffer.from(salt, 'base64'), {
    N: Number(n),
    r: Number(r),
    p: Number(p),
  });
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

/** The stored password hash, or null while no owner password is set. */
export function storedPassword(db: Db): string | null {
  const row = db.prepare('SELECT value FROM settings WHERE key = ?').get(PASSWORD_KEY) as
    { value: string } | undefined;
  return row?.value ?? null;
}

export function saveOwnerPassword(db: Db, hash: string): void {
  db.prepare(
    `INSERT INTO settings (key, value) VALUES (?, ?)
     ON CONFLICT (key) DO UPDATE SET value = excluded.value`,
  ).run(PASSWORD_KEY, hash);
}

/** Removes the owner password and every login, so a new password can be set. */
export function resetOwnerPassword(db: Db): void {
  db.transaction(() => {
    db.prepare('DELETE FROM settings WHERE key = ?').run(PASSWORD_KEY);
    db.prepare('DELETE FROM sessions').run();
  })();
}

function hashToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

/** Starts a login. Returns the secret for the cookie. Only a hash of it is stored. */
export function createSession(db: Db, now: Date): string {
  const token = randomBytes(32).toString('base64url');
  db.prepare('DELETE FROM sessions WHERE expires_at < ?').run(now.toISOString());
  db.prepare('INSERT INTO sessions (token_hash, expires_at) VALUES (?, ?)').run(
    hashToken(token),
    new Date(now.getTime() + SESSION_MS).toISOString(),
  );
  return token;
}

export interface FoundSession {
  /** True when the login was made longer, so the cookie should be sent again. */
  renewed: boolean;
}

/** Looks up a login by its cookie secret. Null if there is none, or it has run out. */
export function findSession(db: Db, token: string, now: Date): FoundSession | null {
  const row = db
    .prepare('SELECT expires_at FROM sessions WHERE token_hash = ?')
    .get(hashToken(token)) as { expires_at: string } | undefined;
  if (row === undefined) {
    return null;
  }
  const expires = Date.parse(row.expires_at);
  if (!(expires > now.getTime())) {
    return null;
  }
  if (expires - now.getTime() < SESSION_MS - RENEW_AFTER_MS) {
    db.prepare('UPDATE sessions SET expires_at = ? WHERE token_hash = ?').run(
      new Date(now.getTime() + SESSION_MS).toISOString(),
      hashToken(token),
    );
    return { renewed: true };
  }
  return { renewed: false };
}

export function deleteSession(db: Db, token: string): void {
  db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(hashToken(token));
}

/** The value of one cookie in a `Cookie` header, or null. */
export function readCookie(header: string | undefined, name: string): string | null {
  for (const part of (header ?? '').split(';')) {
    const index = part.indexOf('=');
    if (index > 0 && part.slice(0, index).trim() === name) {
      return part.slice(index + 1).trim();
    }
  }
  return null;
}

/** The `Set-Cookie` value for a login. The cookie can't be read by scripts and is not sent from other sites. */
export function sessionCookie(token: string): string {
  return `${SESSION_COOKIE}=${token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${SESSION_MS / 1000}`;
}

/** The `Set-Cookie` value that removes the login cookie. */
export function clearedSessionCookie(): string {
  return `${SESSION_COOKIE}=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0`;
}

/** True for a request that comes from the computer that runs the server. */
export function isLocalAddress(address: string): boolean {
  return address === '127.0.0.1' || address === '::1' || address.startsWith('::ffff:127.');
}

/**
 * Slows down guessing: after 5 wrong passwords from one address in a row, that
 * address is turned away for 5 minutes.
 */
export class LoginLimiter {
  private readonly failures = new Map<
    string,
    { count: number; last: number; blockedUntil: number }
  >();

  constructor(
    private readonly maxFailures = 5,
    private readonly blockMs = 5 * 60 * 1000,
  ) {}

  /** Milliseconds this address must still wait, or 0. */
  wait(address: string, now: number): number {
    const blockedUntil = this.failures.get(address)?.blockedUntil ?? 0;
    return Math.max(0, blockedUntil - now);
  }

  failed(address: string, now: number): void {
    const before = this.failures.get(address);
    // Old failures are forgotten, so a few slips over a long time never add up to a block.
    const count = (before !== undefined && now - before.last < this.blockMs ? before.count : 0) + 1;
    this.failures.set(
      address,
      count >= this.maxFailures
        ? { count: 0, last: now, blockedUntil: now + this.blockMs }
        : { count, last: now, blockedUntil: 0 },
    );
  }

  succeeded(address: string): void {
    this.failures.delete(address);
  }
}
