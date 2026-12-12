import type { FastifyInstance } from 'fastify';
import { createHash } from 'node:crypto';
import http from 'node:http';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { buildServer } from '../src/app.js';
import { openDatabase } from '../src/db/database.js';
import { pngPath } from './helpers/thumbs.js';
import { pieceThumbnailKey } from '../src/thumbnails/pieceHash.js';
import type { ModelsResponse, SamplesResponse } from '@layerloft/shared';
import { boxStl } from './helpers/mesh.js';
import { makeZip } from './helpers/zip.js';

let app: FastifyInstance;
let root: string;
let library: string;
let samples: string;
let thumbnails: string;

const hashOf = (data: Buffer) => createHash('sha256').update(data).digest('hex');

function start(extra: { thumbnailMaxBytes?: number; withThumbnails?: boolean } = {}) {
  app = buildServer({
    openForTests: true,
    db: openDatabase(':memory:'),
    samplesDir: samples,
    ...(extra.withThumbnails === false ? {} : { filesDir: thumbnails }),
    ...(extra.thumbnailMaxBytes === undefined
      ? {}
      : { thumbnailMaxBytes: extra.thumbnailMaxBytes }),
  });
}

beforeEach(() => {
  root = mkdtempSync(path.join(tmpdir(), 'layerloft-thumbapi-'));
  library = path.join(root, 'library');
  samples = path.join(root, 'samples');
  thumbnails = path.join(root, 'data', 'files');
  mkdirSync(library);
  mkdirSync(samples);
});

afterEach(async () => {
  await app.close();
  rmSync(root, { recursive: true, force: true });
});

async function addFolderAndScan() {
  await app.inject({ method: 'POST', url: '/api/folders', payload: { path: library } });
  await app.inject({ method: 'POST', url: '/api/scan' });
}

describe('thumbnails of the pieces of a zip', () => {
  it('are drawn after a scan, and each piece says which one is its own', async () => {
    const a = boxStl([10, 10, 10]);
    const b = boxStl([4, 4, 20]);
    const zip = makeZip({ 'a.stl': a, 'b.stl': b });
    writeFileSync(path.join(library, 'pieces.zip'), zip);
    start();

    await addFolderAndScan();

    const { models } = (
      await app.inject({ method: 'GET', url: '/api/models' })
    ).json<ModelsResponse>();
    const parts = models[0]?.files[0]?.parts ?? [];
    expect(parts.map((part) => part.thumbnail)).toEqual([
      pieceThumbnailKey(hashOf(zip), 'a.stl'),
      pieceThumbnailKey(hashOf(zip), 'b.stl'),
    ]);
    for (const part of parts) {
      await vi.waitFor(() => expect(existsSync(pngPath(thumbnails, part.thumbnail))).toBe(true));
      const response = await app.inject({
        method: 'GET',
        url: `/api/thumbnails/${part.thumbnail}`,
      });
      expect(response.statusCode).toBe(200);
      expect(response.headers['content-type']).toBe('image/png');
    }
  });

  it('are named in the samples too', async () => {
    const zip = makeZip({ 'a.stl': boxStl() });
    writeFileSync(path.join(samples, 'parts.zip'), zip);
    start();

    const { samples: list } = (
      await app.inject({ method: 'GET', url: '/api/samples' })
    ).json<SamplesResponse>();

    expect(list[0]?.files[0]?.parts[0]?.thumbnail).toBe(pieceThumbnailKey(hashOf(zip), 'a.stl'));
  });
});

describe('thumbnails after a scan', () => {
  it('are drawn in the background, outside the model folders', async () => {
    const stl = boxStl();
    writeFileSync(path.join(library, 'cone.stl'), stl);
    start();

    await addFolderAndScan();

    const file = pngPath(thumbnails, hashOf(stl));
    await vi.waitFor(() => expect(existsSync(file)).toBe(true));
    expect(existsSync(path.join(library, `${hashOf(stl)}.png`))).toBe(false);
  });

  it('serve the own JPEG picture of a zip as a JPEG', async () => {
    const photo = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.from('photo')]);
    const zip = makeZip({ 'a.stl': boxStl(), 'cover.jpg': photo });
    writeFileSync(path.join(library, 'set.zip'), zip);
    start();

    await addFolderAndScan();

    await vi.waitFor(() => expect(existsSync(pngPath(thumbnails, hashOf(zip)))).toBe(true));
    const response = await app.inject({ method: 'GET', url: `/api/thumbnails/${hashOf(zip)}` });
    expect(response.headers['content-type']).toBe('image/jpeg');
    expect(response.rawPayload.equals(photo)).toBe(true);
  });

  it('do not hold up the scan', async () => {
    writeFileSync(path.join(library, 'cone.stl'), boxStl());
    start();
    await app.inject({ method: 'POST', url: '/api/folders', payload: { path: library } });

    const scan = await app.inject({ method: 'POST', url: '/api/scan' });

    expect(scan.statusCode).toBe(200);
    expect(scan.json<{ summary: { added: number } }>().summary.added).toBe(1);
  });

  it('are drawn when the server starts, for models scanned before and for the samples', async () => {
    const stl = boxStl();
    const sample = boxStl([3, 4, 5]);
    writeFileSync(path.join(library, 'old.stl'), stl);
    writeFileSync(path.join(samples, 'sample.stl'), sample);
    const database = path.join(root, 'library.db');
    app = buildServer({ openForTests: true, db: openDatabase(database) });
    await addFolderAndScan();
    await app.close();
    expect(existsSync(thumbnails)).toBe(false);

    app = buildServer({
      openForTests: true,
      db: openDatabase(database),
      samplesDir: samples,
      filesDir: thumbnails,
    });
    await app.ready();

    await vi.waitFor(() => expect(existsSync(pngPath(thumbnails, hashOf(stl)))).toBe(true));
    await vi.waitFor(() => expect(existsSync(pngPath(thumbnails, hashOf(sample)))).toBe(true));
  });

  it('tell open pages when new ones are ready', async () => {
    writeFileSync(path.join(library, 'cone.stl'), boxStl());
    start();
    await app.inject({ method: 'POST', url: '/api/folders', payload: { path: library } });
    const address = await app.listen({ host: '127.0.0.1', port: 0 });
    const received: string[] = [];
    const request = http.get(`${address}/api/events`, (response) => {
      response.setEncoding('utf8');
      response.on('data', (chunk: string) => received.push(chunk));
    });
    request.on('error', () => undefined);
    await vi.waitFor(() => expect(received.join('')).toContain(': connected'));

    await app.inject({ method: 'POST', url: '/api/scan' });

    // one for the scan, and one when the thumbnail is there
    const events = () => received.join('').split('event: library-changed').length - 1;
    await vi.waitFor(() => expect(events()).toBe(2));
    request.destroy();
  });

  it('leave a model over the size limit without one', async () => {
    const stl = boxStl();
    writeFileSync(path.join(library, 'big.stl'), stl);
    start({ thumbnailMaxBytes: 10 });

    await addFolderAndScan();
    await new Promise((resolve) => setTimeout(resolve, 100));

    expect(existsSync(pngPath(thumbnails, hashOf(stl)))).toBe(false);
  });

  it('are not made without a thumbnails folder', async () => {
    writeFileSync(path.join(library, 'cone.stl'), boxStl());
    start({ withThumbnails: false });
    await addFolderAndScan();
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(existsSync(thumbnails)).toBe(false);
  });
});

describe('GET /api/thumbnails/:hash', () => {
  it('serves the PNG of a hash', async () => {
    const stl = boxStl();
    writeFileSync(path.join(library, 'cone.stl'), stl);
    start();
    await addFolderAndScan();
    const hash = hashOf(stl);
    await vi.waitFor(() => expect(existsSync(pngPath(thumbnails, hash))).toBe(true));

    const response = await app.inject({ method: 'GET', url: `/api/thumbnails/${hash}` });

    expect(response.statusCode).toBe(200);
    expect(response.headers['content-type']).toBe('image/png');
    expect(response.headers['x-content-type-options']).toBe('nosniff');
    expect(response.headers['etag']).toBe(`"${hash}"`);
    expect(response.rawPayload.subarray(1, 4).toString('ascii')).toBe('PNG');
  });

  it('answers No content for a model that has no thumbnail, so the browser logs no error', async () => {
    start();
    for (const key of ['0'.repeat(64), `${'0'.repeat(64)}/${'1'.repeat(64)}`]) {
      const response = await app.inject({ method: 'GET', url: `/api/thumbnails/${key}` });
      expect(response.statusCode).toBe(204);
      expect(response.body).toBe('');
      expect(response.headers['cache-control']).toBe('no-cache');
    }
  });

  it('only accepts a hash, so no other file can be asked for', async () => {
    mkdirSync(thumbnails, { recursive: true });
    writeFileSync(path.join(root, 'data', 'layerloft.db'), 'secret');
    writeFileSync(path.join(thumbnails, 'notes.png'), 'png');
    start();

    for (const name of [
      'notes',
      '..%2Flayerloft.db',
      '..%2F..%2Fdata%2Flayerloft.db',
      'ABC',
      '%00',
      `${'0'.repeat(64)}/..%2F..%2Flayerloft.db`,
      `${'0'.repeat(64)}/notes`,
      `${'0'.repeat(64)}/${'0'.repeat(64)}/${'0'.repeat(64)}`,
    ]) {
      const response = await app.inject({ method: 'GET', url: `/api/thumbnails/${name}` });
      expect(response.statusCode).toBe(404);
      expect(response.body).not.toContain('secret');
    }
  });

  it('answers No content when there is no thumbnails folder', async () => {
    start({ withThumbnails: false });
    const response = await app.inject({ method: 'GET', url: `/api/thumbnails/${'0'.repeat(64)}` });
    expect(response.statusCode).toBe(204);
  });
});
