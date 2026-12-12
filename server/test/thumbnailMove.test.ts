import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { isThumbnailKey, thumbnailFolder } from '@layerloft/shared';
import type { FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { buildServer } from '../src/app.js';
import { openDatabase } from '../src/db/database.js';
import { moveOldThumbnails } from '../src/thumbnails/moveOld.js';
import { legacyPieceThumbnailHash, pieceThumbnailKey } from '../src/thumbnails/pieceHash.js';
import { failedFile, pngPath } from './helpers/thumbs.js';
import { boxStl } from './helpers/mesh.js';
import { createHash } from 'node:crypto';

let root: string;
let oldDir: string;
let files: string;
let app: FastifyInstance | undefined;

const ZIP = 'a'.repeat(64);
const PLAIN = 'b'.repeat(64);

beforeEach(() => {
  root = mkdtempSync(path.join(tmpdir(), 'layerloft-move-'));
  oldDir = path.join(root, 'thumbnails');
  files = path.join(root, 'files');
  mkdirSync(oldDir);
});

afterEach(async () => {
  await app?.close();
  app = undefined;
  rmSync(root, { recursive: true, force: true });
});

describe('thumbnail names', () => {
  it('accept a file hash, or a zip hash and a piece hash, and nothing else', () => {
    expect(isThumbnailKey(PLAIN)).toBe(true);
    expect(isThumbnailKey(`${ZIP}/${PLAIN}`)).toBe(true);
    for (const key of [
      '',
      'abc',
      `${ZIP}/`,
      `/${ZIP}`,
      `${ZIP}/${PLAIN}/${PLAIN}`,
      `${ZIP}/..`,
      'A'.repeat(64),
    ]) {
      expect(isThumbnailKey(key)).toBe(false);
      expect(thumbnailFolder(key)).toBeNull();
    }
  });

  it('give a folder for each file, inside a folder for the first two letters', () => {
    expect(thumbnailFolder(PLAIN)).toBe(`bb/${PLAIN}`);
    expect(thumbnailFolder(`${ZIP}/${PLAIN}`)).toBe(`aa/${ZIP}/parts/${PLAIN}`);
  });
});

describe('moveOldThumbnails', () => {
  it('moves the thumbnails of files and pieces, and the failed notes, into their folders', async () => {
    writeFileSync(path.join(oldDir, `${PLAIN}.png`), 'plain');
    writeFileSync(path.join(oldDir, `${ZIP}.png`), 'zip');
    writeFileSync(path.join(oldDir, `${legacyPieceThumbnailHash(ZIP, 'a/lid.stl')}.png`), 'lid');
    writeFileSync(path.join(oldDir, `${legacyPieceThumbnailHash(ZIP, 'base.stl')}.failed`), '1\n');

    const moved = await moveOldThumbnails(oldDir, files, [
      { hash: PLAIN, parts: [] },
      { hash: ZIP, parts: [{ name: 'a/lid.stl' }, { name: 'base.stl' }] },
    ]);

    expect(moved).toBe(3);
    expect(readFileSync(pngPath(files, PLAIN), 'utf8')).toBe('plain');
    expect(readFileSync(pngPath(files, ZIP), 'utf8')).toBe('zip');
    expect(readFileSync(pngPath(files, pieceThumbnailKey(ZIP, 'a/lid.stl')), 'utf8')).toBe('lid');
    expect(readFileSync(failedFile(files, pieceThumbnailKey(ZIP, 'base.stl')), 'utf8')).toBe('1\n');
    // Everything was moved, so the old folder is gone.
    expect(existsSync(oldDir)).toBe(false);
  });

  it('leaves what it cannot name, and keeps the folder then', async () => {
    writeFileSync(path.join(oldDir, `${PLAIN}.png`), 'plain');
    writeFileSync(path.join(oldDir, `${'c'.repeat(64)}.png`), 'unknown');
    writeFileSync(path.join(oldDir, 'notes.txt'), 'mine');

    const moved = await moveOldThumbnails(oldDir, files, [{ hash: PLAIN, parts: [] }]);

    expect(moved).toBe(1);
    expect(existsSync(path.join(oldDir, `${PLAIN}.png`))).toBe(false);
    expect(readFileSync(path.join(oldDir, `${'c'.repeat(64)}.png`), 'utf8')).toBe('unknown');
    expect(readFileSync(path.join(oldDir, 'notes.txt'), 'utf8')).toBe('mine');
  });

  it('does nothing when there is no old folder', async () => {
    rmSync(oldDir, { recursive: true });

    expect(await moveOldThumbnails(oldDir, files, [{ hash: PLAIN, parts: [] }])).toBe(0);
    expect(existsSync(files)).toBe(false);
  });
});

describe('the server', () => {
  it('moves the old thumbnails of the library into place, and serves them from there', async () => {
    const library = path.join(root, 'library');
    mkdirSync(library);
    const stl = boxStl([10, 10, 10]);
    writeFileSync(path.join(library, 'cone.stl'), stl);
    const hash = createHash('sha256').update(stl).digest('hex');
    writeFileSync(path.join(oldDir, `${hash}.png`), 'old picture');
    app = buildServer({
      openForTests: true,
      db: openDatabase(':memory:'),
      samplesDir: path.join(root, 'samples'),
      filesDir: files,
      oldThumbnailsDir: oldDir,
    });
    await app.inject({ method: 'POST', url: '/api/folders', payload: { path: library } });
    await app.inject({ method: 'POST', url: '/api/scan' });

    await vi.waitFor(() => expect(existsSync(oldDir)).toBe(false));

    // The old picture is kept as it was, not drawn again.
    expect(readFileSync(pngPath(files, hash), 'utf8')).toBe('old picture');
    const response = await app.inject({ method: 'GET', url: `/api/thumbnails/${hash}` });
    expect(response.statusCode).toBe(200);
    expect(response.body).toBe('old picture');
  });
});
