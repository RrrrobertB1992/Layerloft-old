import type { Folder, Model, ModelsResponse, SamplesResponse } from '@layerloft/shared';
import type { FastifyInstance } from 'fastify';
import {
  mkdirSync,
  mkdtempSync,
  renameSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { buildServer } from '../src/app.js';
import { openDatabase } from '../src/db/database.js';

let app: FastifyInstance;
let root: string;
let library: string;
let samples: string;

beforeEach(() => {
  root = mkdtempSync(path.join(tmpdir(), 'layerloft-content-'));
  library = path.join(root, 'library');
  samples = path.join(root, 'samples');
  mkdirSync(library);
  mkdirSync(samples);
  app = buildServer({ openForTests: true, db: openDatabase(':memory:'), samplesDir: samples });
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
  const response = await app.inject({ method: 'GET', url: '/api/models' });
  return response.json<ModelsResponse>().models;
}

function content(id: number) {
  return app.inject({ method: 'GET', url: `/api/files/${id}/content` });
}

describe('GET /api/files/:id/content', () => {
  it('sends the bytes of a library file', async () => {
    writeFileSync(path.join(library, 'cone.stl'), 'solid cone');
    const [model] = await scanLibrary();

    const response = await content(model!.files[0]!.id);

    expect(response.statusCode).toBe(200);
    expect(response.body).toBe('solid cone');
    expect(response.headers['content-type']).toBe('application/octet-stream');
    expect(response.headers['content-length']).toBe('10');
    expect(response.headers['x-content-type-options']).toBe('nosniff');
  });

  it('sends a sample file by its negative id', async () => {
    writeFileSync(path.join(samples, 'cone.stl'), 'solid sample');
    const list = await app.inject({ method: 'GET', url: '/api/samples' });
    const [sample] = list.json<SamplesResponse>().samples;

    const response = await content(sample!.files[0]!.id);

    expect(response.statusCode).toBe(200);
    expect(response.body).toBe('solid sample');
  });

  it('does not change the file', async () => {
    const file = path.join(library, 'cone.stl');
    writeFileSync(file, 'solid cone');
    const [model] = await scanLibrary();

    await content(model!.files[0]!.id);

    const again = await content(model!.files[0]!.id);
    expect(again.body).toBe('solid cone');
  });

  it('answers 404 for an id the library does not have', async () => {
    expect((await content(999)).statusCode).toBe(404);
    expect((await content(-5)).statusCode).toBe(404);
  });

  it('rejects an id that is not a whole number', async () => {
    const response = await app.inject({ method: 'GET', url: '/api/files/abc/content' });
    expect(response.statusCode).toBe(400);
    const path2 = await app.inject({
      method: 'GET',
      url: '/api/files/..%2F..%2Fetc%2Fpasswd/content',
    });
    expect(path2.statusCode).toBe(400);
  });

  it('answers 404 once the file has been removed from disk', async () => {
    const file = path.join(library, 'cone.stl');
    writeFileSync(file, 'solid cone');
    const [model] = await scanLibrary();
    unlinkSync(file);

    expect((await content(model!.files[0]!.id)).statusCode).toBe(404);
  });

  it('answers 404 for a file that a scan found missing', async () => {
    const file = path.join(library, 'cone.stl');
    writeFileSync(file, 'solid cone');
    const [model] = await scanLibrary();
    unlinkSync(file);
    await app.inject({ method: 'POST', url: '/api/scan' });

    expect((await content(model!.files[0]!.id)).statusCode).toBe(404);
  });

  it('keeps answering 404 for a missing file that reappears until the next scan', async () => {
    const file = path.join(library, 'cone.stl');
    writeFileSync(file, 'solid cone');
    const [model] = await scanLibrary();
    unlinkSync(file);
    await app.inject({ method: 'POST', url: '/api/scan' });
    writeFileSync(file, 'solid cone');

    expect((await content(model!.files[0]!.id)).statusCode).toBe(404);
  });

  it('never follows a symbolic link put in the place of the file', async () => {
    const secret = path.join(root, 'secret.txt');
    writeFileSync(secret, 'top secret');
    const file = path.join(library, 'cone.stl');
    writeFileSync(file, 'solid cone');
    const [model] = await scanLibrary();
    unlinkSync(file);
    symlinkSync(secret, file);

    const response = await content(model!.files[0]!.id);

    expect(response.statusCode).toBe(404);
    expect(response.body).not.toContain('top secret');
  });

  it('answers 404 after the watched folder is removed', async () => {
    writeFileSync(path.join(library, 'cone.stl'), 'solid cone');
    const [model] = await scanLibrary();
    const folders = await app.inject({ method: 'GET', url: '/api/folders' });
    const id = (folders.json<{ folders: { id: number }[] }>().folders[0] ?? { id: 0 }).id;
    await app.inject({ method: 'DELETE', url: `/api/folders/${id}` });

    expect((await content(model!.files[0]!.id)).statusCode).toBe(404);
  });

  it('answers 404 for a file moved out of the watched folder', async () => {
    const file = path.join(library, 'cone.stl');
    writeFileSync(file, 'solid cone');
    const [model] = await scanLibrary();
    renameSync(file, path.join(root, 'moved.stl'));

    expect((await content(model!.files[0]!.id)).statusCode).toBe(404);
  });
});
