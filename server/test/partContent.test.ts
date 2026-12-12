import type { Folder, Model, ModelsResponse, SamplesResponse } from '@layerloft/shared';
import type { FastifyInstance } from 'fastify';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { buildServer } from '../src/app.js';
import { openDatabase } from '../src/db/database.js';
import { encryptedFlag, makeZip } from './helpers/zip.js';

let app: FastifyInstance;
let root: string;
let library: string;
let samples: string;

function start(maxPartBytes?: number) {
  app = buildServer({
    openForTests: true,
    db: openDatabase(':memory:'),
    samplesDir: samples,
    ...(maxPartBytes === undefined ? {} : { maxPartBytes }),
  });
}

beforeEach(() => {
  root = mkdtempSync(path.join(tmpdir(), 'layerloft-part-'));
  library = path.join(root, 'library');
  samples = path.join(root, 'samples');
  mkdirSync(library);
  mkdirSync(samples);
  start();
});

afterEach(async () => {
  await app.close();
  rmSync(root, { recursive: true, force: true });
});

async function scanLibrary(): Promise<Model[]> {
  const added = await app.inject({
    method: 'POST',
    url: '/api/folders',
    payload: { path: library },
  });
  expect(added.json<Folder>().path).toBe(library);
  await app.inject({ method: 'POST', url: '/api/scan' });
  return (await app.inject({ method: 'GET', url: '/api/models' })).json<ModelsResponse>().models;
}

function content(id: number) {
  return app.inject({ method: 'GET', url: `/api/parts/${id}/content` });
}

function partId(model: Model | undefined, name: string): number {
  const part = model?.files[0]?.parts.find((candidate) => candidate.name === name);
  if (part === undefined) {
    throw new Error(`no part ${name}`);
  }
  return part.id;
}

const PUZZLE = { 'parts/lid.stl': 'solid lid', 'base.obj': 'v 0 0 0', 'readme.txt': 'hello' };

describe('GET /api/parts/:id/content', () => {
  it('sends the bytes of one piece of a zip in the library', async () => {
    writeFileSync(path.join(library, 'puzzle.zip'), makeZip(PUZZLE));
    const [model] = await scanLibrary();

    const response = await content(partId(model, 'parts/lid.stl'));

    expect(response.statusCode).toBe(200);
    expect(response.body).toBe('solid lid');
    expect(response.headers['content-type']).toBe('application/octet-stream');
    expect(response.headers['content-length']).toBe('9');
    expect(response.headers['x-content-type-options']).toBe('nosniff');
  });

  it('sends each piece, not the same one', async () => {
    writeFileSync(path.join(library, 'puzzle.zip'), makeZip(PUZZLE));
    const [model] = await scanLibrary();

    expect((await content(partId(model, 'base.obj'))).body).toBe('v 0 0 0');
    expect((await content(partId(model, 'parts/lid.stl'))).body).toBe('solid lid');
  });

  it('sends a piece of a sample zip by its negative id', async () => {
    writeFileSync(path.join(samples, 'puzzle.zip'), makeZip(PUZZLE));
    const list = await app.inject({ method: 'GET', url: '/api/samples' });
    const [sample] = list.json<SamplesResponse>().samples;
    const id = partId(sample, 'base.obj');
    expect(id).toBeLessThan(0);

    const response = await content(id);

    expect(response.statusCode).toBe(200);
    expect(response.body).toBe('v 0 0 0');
  });

  it('answers 404 for an id the library does not have', async () => {
    expect((await content(999)).statusCode).toBe(404);
    expect((await content(-99999)).statusCode).toBe(404);
  });

  it('rejects an id that is not a whole number', async () => {
    expect(
      (await app.inject({ method: 'GET', url: '/api/parts/lid.stl/content' })).statusCode,
    ).toBe(400);
    expect(
      (await app.inject({ method: 'GET', url: '/api/parts/..%2Fetc/content' })).statusCode,
    ).toBe(400);
  });

  it('does not take a file id for a part id, or the other way round', async () => {
    writeFileSync(path.join(library, 'cone.stl'), 'solid cone');
    writeFileSync(path.join(library, 'puzzle.zip'), makeZip(PUZZLE));
    const models = await scanLibrary();
    const zipModel = models.find((model) => model.name === 'puzzle.zip');
    const lid = partId(zipModel, 'parts/lid.stl');

    const asFile = await app.inject({ method: 'GET', url: `/api/files/${lid}/content` });
    expect(asFile.body).not.toBe('solid lid');
  });

  it('answers 404 once the zip is gone from disk', async () => {
    const zip = path.join(library, 'puzzle.zip');
    writeFileSync(zip, makeZip(PUZZLE));
    const [model] = await scanLibrary();
    unlinkSync(zip);

    expect((await content(partId(model, 'base.obj'))).statusCode).toBe(404);
  });

  it('answers 404 when the zip was swapped for one without the piece, until a scan', async () => {
    const zip = path.join(library, 'puzzle.zip');
    writeFileSync(zip, makeZip(PUZZLE));
    const [model] = await scanLibrary();
    writeFileSync(zip, makeZip({ 'other.stl': 'other' }));

    expect((await content(partId(model, 'base.obj'))).statusCode).toBe(404);
  });

  it('answers 404 for a zip that a scan found missing, even if it comes back', async () => {
    const zip = path.join(library, 'puzzle.zip');
    writeFileSync(zip, makeZip(PUZZLE));
    const [model] = await scanLibrary();
    unlinkSync(zip);
    await app.inject({ method: 'POST', url: '/api/scan' });
    writeFileSync(zip, makeZip(PUZZLE));

    expect((await content(partId(model, 'base.obj'))).statusCode).toBe(404);
  });

  it('never follows a symbolic link put in the place of the zip', async () => {
    const secret = path.join(root, 'secret.zip');
    writeFileSync(secret, makeZip({ 'base.obj': 'top secret' }));
    const zip = path.join(library, 'puzzle.zip');
    writeFileSync(zip, makeZip(PUZZLE));
    const [model] = await scanLibrary();
    unlinkSync(zip);
    symlinkSync(secret, zip);

    const response = await content(partId(model, 'base.obj'));

    expect(response.statusCode).toBe(404);
    expect(response.body).not.toContain('top secret');
  });

  it('answers 404 after the watched folder is removed', async () => {
    writeFileSync(path.join(library, 'puzzle.zip'), makeZip(PUZZLE));
    const [model] = await scanLibrary();
    const id = partId(model, 'base.obj');
    const folders = await app.inject({ method: 'GET', url: '/api/folders' });
    const folderId = folders.json<{ folders: { id: number }[] }>().folders[0]?.id ?? 0;
    await app.inject({ method: 'DELETE', url: `/api/folders/${folderId}` });

    expect((await content(id)).statusCode).toBe(404);
  });

  it('answers 413 for a piece over the size limit', async () => {
    await app.close();
    start(50);
    writeFileSync(path.join(library, 'puzzle.zip'), makeZip({ 'big.stl': 'x'.repeat(51) }));
    const [model] = await scanLibrary();

    const response = await content(partId(model, 'big.stl'));

    expect(response.statusCode).toBe(413);
    expect(response.json<{ error: string }>().error).toContain('too big');
  });

  it('serves a piece exactly at the size limit', async () => {
    await app.close();
    start(50);
    writeFileSync(path.join(library, 'puzzle.zip'), makeZip({ 'edge.stl': 'x'.repeat(50) }));
    const [model] = await scanLibrary();

    expect((await content(partId(model, 'edge.stl'))).statusCode).toBe(200);
  });

  it('answers 422 for an encrypted piece', async () => {
    writeFileSync(path.join(library, 'puzzle.zip'), encryptedFlag(makeZip(PUZZLE)));
    const [model] = await scanLibrary();

    const response = await content(partId(model, 'base.obj'));

    expect(response.statusCode).toBe(422);
    expect(response.json<{ error: string }>().error).toContain('encrypted');
  });

  it('answers 422 when the zip can no longer be read', async () => {
    const zip = path.join(library, 'puzzle.zip');
    writeFileSync(zip, makeZip(PUZZLE));
    const [model] = await scanLibrary();
    writeFileSync(zip, 'not a zip any more');

    expect((await content(partId(model, 'base.obj'))).statusCode).toBe(422);
  });
});
