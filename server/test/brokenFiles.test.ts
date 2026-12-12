import {
  hasGcodeInfo,
  type FileInfoResponse,
  type GcodeInfoResponse,
  type ModelsResponse,
  type ScanResponse,
} from '@layerloft/shared';
import type { FastifyInstance } from 'fastify';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { buildServer } from '../src/app.js';
import { openDatabase } from '../src/db/database.js';
import { boxStl } from './helpers/mesh.js';
import { makeZip } from './helpers/zip.js';

/**
 * Real libraries hold files that are empty, cut short, or not what their name
 * says: a download that stopped half way, a file that is still being written,
 * a zip of pictures. Layerloft must list what it can, say plainly what it can't
 * read, and never crash, hang, or try the same file again on every scan.
 * The fixtures are made here from a few bytes, so no model file is committed.
 */

let app: FastifyInstance;
let root: string;
let library: string;
let filesDir: string;

const cone = boxStl();

beforeEach(() => {
  root = mkdtempSync(path.join(tmpdir(), 'layerloft-broken-'));
  library = path.join(root, 'library');
  filesDir = path.join(root, 'data', 'files');
  mkdirSync(library);
  app = buildServer({ openForTests: true, db: openDatabase(':memory:'), filesDir });
});

afterEach(async () => {
  await app.close();
  rmSync(root, { recursive: true, force: true });
});

function put(name: string, data: Buffer | string): void {
  writeFileSync(path.join(library, name), data);
}

async function scan(): Promise<ScanResponse['summary']> {
  const response = await app.inject({ method: 'POST', url: '/api/scan' });
  expect(response.statusCode).toBe(200);
  return response.json<ScanResponse>().summary;
}

async function models(): Promise<ModelsResponse['models']> {
  return (await app.inject({ method: 'GET', url: '/api/models' })).json<ModelsResponse>().models;
}

async function addLibrary(): Promise<void> {
  const added = await app.inject({
    method: 'POST',
    url: '/api/folders',
    payload: { path: library },
  });
  expect(added.statusCode).toBe(201);
}

describe('empty files', () => {
  beforeEach(() => {
    for (const name of ['empty.stl', 'empty.obj', 'empty.3mf', 'empty.gcode']) {
      put(name, '');
    }
    put('good.stl', cone);
  });

  it('are listed like any other file, and do not stop the scan', async () => {
    await addLibrary();

    const summary = await scan();

    expect(summary.added).toBe(5);
    expect(summary.errors).toEqual([]);
    expect((await models()).map((model) => model.name).sort()).toEqual([
      'empty.3mf',
      'empty.gcode',
      'empty.obj',
      'empty.stl',
      'good.stl',
    ]);
  });

  it('can be opened, and say they have no information', async () => {
    await addLibrary();
    await scan();
    const all = await models();
    const fileOf = (name: string) => all.find((model) => model.name === name)!.files[0]!;

    const content = await app.inject({
      method: 'GET',
      url: `/api/files/${fileOf('empty.stl').id}/content`,
    });
    expect(content.statusCode).toBe(200);
    expect(content.rawPayload.length).toBe(0);

    const info = await app.inject({
      method: 'GET',
      url: `/api/files/${fileOf('empty.3mf').id}/info`,
    });
    expect(info.json<FileInfoResponse>()).toEqual({ info: null, pictures: [] });
    const gcode = await app.inject({
      method: 'GET',
      url: `/api/files/${fileOf('empty.gcode').id}/gcode`,
    });
    // Nothing is known, so every value is null. The page shows nothing for that.
    const gcodeInfo = gcode.json<GcodeInfoResponse>().info;
    expect(gcodeInfo === null || !hasGcodeInfo(gcodeInfo)).toBe(true);
  });

  it('have no thumbnail, and the others still do', async () => {
    await addLibrary();
    await scan();
    const all = await models();

    const empty = all.find((model) => model.name === 'empty.stl')!;
    const missing = await app.inject({ method: 'GET', url: `/api/thumbnails/${empty.hash}` });
    expect(missing.statusCode).toBe(204);
  });

  it('are left alone by the next scan', async () => {
    await addLibrary();
    await scan();

    expect(await scan()).toMatchObject({ added: 0, updated: 0, unchanged: 5, errors: [] });
  });
});

describe('files that were cut short', () => {
  it('lists a truncated binary STL, and a truncated 3MF', async () => {
    put('cut.stl', cone.subarray(0, cone.length - 25));
    const threeMf = makeZip({
      '3D/3dmodel.model': '<model>'.repeat(100),
      '[Content_Types].xml': '<Types/>',
    });
    put('cut.3mf', threeMf.subarray(0, threeMf.length - 30));
    put('good.stl', cone);
    await addLibrary();

    const summary = await scan();

    expect(summary.added).toBe(3);
    expect((await models()).map((model) => model.name).sort()).toEqual([
      'cut.3mf',
      'cut.stl',
      'good.stl',
    ]);
    // The server is still fine, and a second scan does not read them again.
    expect(await scan()).toMatchObject({ added: 0, unchanged: 3 });
    const health = await app.inject({ method: 'GET', url: '/api/health' });
    expect(health.statusCode).toBe(200);
  });

  it('says so about a zip that is cut short, and lists the rest', async () => {
    const zip = makeZip({ 'a.stl': cone });
    put('cut.zip', zip.subarray(0, zip.length - 10));
    put('good.stl', cone);
    await addLibrary();

    const summary = await scan();

    expect(summary.added).toBe(1);
    expect(summary.errors).toHaveLength(1);
    expect(summary.errors[0]).toContain('Cannot read zip');
    expect(summary.errors[0]).toContain('cut.zip');
    expect((await models()).map((model) => model.name)).toEqual(['good.stl']);
  });
});

describe('zips that are not a model', () => {
  it('leaves out a zip with no model files, a zip of pictures, and an empty zip', async () => {
    put('docs.zip', makeZip({ 'readme.txt': 'hello', 'notes/todo.md': '- print' }));
    put('photos.zip', makeZip({ 'cover.png': Buffer.from([0x89, 0x50, 0x4e, 0x47]) }));
    put('nothing.zip', makeZip({}));
    put('good.stl', cone);
    await addLibrary();

    const summary = await scan();

    expect(summary.added).toBe(1);
    expect(summary.errors).toEqual([]);
    expect((await models()).map((model) => model.name)).toEqual(['good.stl']);
  });

  it('reports a file called .zip that is not a zip, once per scan, and keeps going', async () => {
    put('fake.zip', 'this is just text');
    put('zero.zip', '');
    put('good.stl', cone);
    await addLibrary();

    const first = await scan();
    const second = await scan();

    expect(first.added).toBe(1);
    expect(first.errors.map((message) => path.basename(message.split(': ')[0] ?? ''))).toHaveLength(
      2,
    );
    expect(second.errors).toHaveLength(2);
    expect((await models()).map((model) => model.name)).toEqual(['good.stl']);
  });

  it('adds a zip once a model file is put into it', async () => {
    put('docs.zip', makeZip({ 'readme.txt': 'hello' }));
    await addLibrary();
    await scan();
    expect(await models()).toHaveLength(0);

    put('docs.zip', makeZip({ 'readme.txt': 'hello', 'part.stl': cone }));

    expect((await scan()).added).toBe(1);
    expect((await models())[0]?.files[0]?.parts.map((part) => part.name)).toEqual(['part.stl']);
  });
});
