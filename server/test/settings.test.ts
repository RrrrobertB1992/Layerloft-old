import type { FastifyInstance } from 'fastify';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SettingsResponse } from '@layerloft/shared';
import { buildServer } from '../src/app.js';
import { migrate, openDatabase, type Db } from '../src/db/database.js';
import { migrations } from '../src/db/migrations.js';
import { getServerSettings, saveServerSettings } from '../src/library/settings.js';
import { pngPath } from './helpers/thumbs.js';

const MB = 1024 * 1024;
const hashOf = (data: Buffer) => createHash('sha256').update(data).digest('hex');

/**
 * A box as an OBJ, made over `bytes` long by comment lines, which the reader
 * skips. It is big on disk but quick to draw.
 */
function bigObj(bytes: number): Buffer {
  const box = [
    'v 0 0 0',
    'v 10 0 0',
    'v 10 10 0',
    'v 0 10 0',
    'v 0 0 10',
    'v 10 0 10',
    'v 10 10 10',
    'v 0 10 10',
    'f 1 3 2',
    'f 1 4 3',
    'f 5 6 7',
    'f 5 7 8',
    'f 1 2 6',
    'f 1 6 5',
    'f 2 3 7',
    'f 2 7 6',
    'f 3 4 8',
    'f 3 8 7',
    'f 4 1 5',
    'f 4 5 8',
  ].join('\n');
  const comment = `# ${'x'.repeat(98)}\n`;
  return Buffer.from(`${comment.repeat(Math.ceil(bytes / comment.length))}${box}\n`);
}

describe('server settings', () => {
  let db: Db;
  beforeEach(() => {
    db = openDatabase(':memory:');
  });
  afterEach(() => db.close());

  it('has the 50 MB default until it is changed, and keeps a change', () => {
    expect(getServerSettings(db)).toEqual({ thumbnailMaxMb: 50 });
    saveServerSettings(db, { thumbnailMaxMb: 200 });
    saveServerSettings(db, { thumbnailMaxMb: 120 });
    expect(getServerSettings(db)).toEqual({ thumbnailMaxMb: 120 });
  });

  it('uses the default for a saved value that is not allowed', () => {
    db.prepare(`INSERT INTO settings (key, value) VALUES ('thumbnailMaxMb', '9000')`).run();
    expect(getServerSettings(db)).toEqual({ thumbnailMaxMb: 50 });
  });

  it('is added to a database made before settings, with nothing in it', () => {
    const raw = new Database(':memory:');
    for (const [index, sql] of migrations.slice(0, 9).entries()) {
      raw.exec(sql);
      raw.pragma(`user_version = ${index + 1}`);
    }
    migrate(raw);
    expect(raw.pragma('user_version', { simple: true })).toBe(migrations.length);
    expect(raw.prepare('SELECT * FROM settings').all()).toEqual([]);
    raw.close();
  });
});

describe('the settings API', () => {
  let app: FastifyInstance;
  let root: string;
  let library: string;
  let files: string;

  beforeEach(() => {
    root = mkdtempSync(path.join(tmpdir(), 'layerloft-settings-'));
    library = path.join(root, 'library');
    files = path.join(root, 'data', 'files');
    mkdirSync(library);
    app = buildServer({ openForTests: true, db: openDatabase(':memory:'), filesDir: files });
  });
  afterEach(async () => {
    await app.close();
    rmSync(root, { recursive: true, force: true });
  });

  const put = (payload: Record<string, unknown>) =>
    app.inject({ method: 'PUT', url: '/api/settings', payload });

  it('gives the settings, and saves a new limit', async () => {
    expect((await app.inject({ method: 'GET', url: '/api/settings' })).json()).toEqual({
      settings: { thumbnailMaxMb: 50 },
    });
    const response = await put({ thumbnailMaxMb: 500 });
    expect(response.statusCode).toBe(200);
    // Nothing was skipped for its size, so a higher limit draws nothing.
    expect(response.json<SettingsResponse>()).toEqual({
      settings: { thumbnailMaxMb: 500 },
      drawing: 0,
    });
    // A lower limit draws nothing either, and does not say so.
    expect((await put({ thumbnailMaxMb: 40 })).json()).toEqual({
      settings: { thumbnailMaxMb: 40 },
    });
    expect((await app.inject({ method: 'GET', url: '/api/settings' })).json()).toEqual({
      settings: { thumbnailMaxMb: 40 },
    });
  });

  it.each([[0], [501], [2.5], ['80'], [null]])('refuses %j', async (thumbnailMaxMb) => {
    const response = await put({ thumbnailMaxMb });
    expect(response.statusCode).toBe(400);
    expect(response.json<{ error: string }>().error).toBe(
      'the thumbnail size limit is a whole number of MB from 1 to 500',
    );
  });

  it('refuses a body without the limit, or with other settings', async () => {
    expect((await put({})).statusCode).toBe(400);
    expect((await put({ thumbnailMaxMb: 60, other: 1 })).statusCode).toBe(400);
  });

  it('draws a model that was too big as soon as the limit is raised, and keeps it when lowered', async () => {
    const big = bigObj(2 * MB);
    const small = bigObj(0);
    writeFileSync(path.join(library, 'big.obj'), big);
    writeFileSync(path.join(library, 'small.obj'), small);
    await put({ thumbnailMaxMb: 1 });
    await app.inject({ method: 'POST', url: '/api/folders', payload: { path: library } });
    await app.inject({ method: 'POST', url: '/api/scan' });
    const thumbnail = pngPath(files, hashOf(big));

    // The small model is drawn after the scan, and the big one is skipped.
    await vi.waitFor(() => expect(existsSync(pngPath(files, hashOf(small)))).toBe(true), {
      timeout: 4_000,
    });
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(existsSync(thumbnail)).toBe(false);

    // 2 MB is not under 2, so that limit draws nothing yet.
    expect((await put({ thumbnailMaxMb: 2 })).json<SettingsResponse>().drawing).toBe(0);
    // The answer says that the skipped model is drawn now.
    expect((await put({ thumbnailMaxMb: 3 })).json<SettingsResponse>().drawing).toBe(1);
    await vi.waitFor(() => expect(existsSync(thumbnail)).toBe(true), { timeout: 4_000 });
    // Once it is drawn, a higher limit has nothing more to draw.
    expect((await put({ thumbnailMaxMb: 10 })).json<SettingsResponse>().drawing).toBe(0);

    await put({ thumbnailMaxMb: 1 });
    await app.inject({ method: 'POST', url: '/api/scan' });
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(existsSync(thumbnail)).toBe(true);
  });
});
