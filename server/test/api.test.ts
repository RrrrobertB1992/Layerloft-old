import type { Folder, ModelsResponse, ScanResponse } from '@layerloft/shared';
import type { FastifyInstance } from 'fastify';
import { existsSync, mkdirSync, mkdtempSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import os, { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { buildServer } from '../src/app.js';
import { openDatabase } from '../src/db/database.js';
import { makeZip } from './helpers/zip.js';

let app: FastifyInstance;
let root: string;

beforeEach(() => {
  app = buildServer({ openForTests: true, db: openDatabase(':memory:') });
  root = mkdtempSync(path.join(tmpdir(), 'layerloft-api-'));
});

afterEach(async () => {
  await app.close();
  rmSync(root, { recursive: true, force: true });
});

function addFolder(payload: unknown) {
  return app.inject({ method: 'POST', url: '/api/folders', payload: payload as object });
}

describe('POST /api/folders', () => {
  it('adds a folder with the default settings', async () => {
    const response = await addFolder({ path: root });

    expect(response.statusCode).toBe(201);
    expect(response.json<Folder>()).toMatchObject({
      path: root,
      recursive: true,
      extensions: ['.stl', '.3mf', '.obj', '.step', '.stp', '.zip', '.gcode'],
    });
  });

  it('normalizes the file extensions', async () => {
    const response = await addFolder({
      path: root,
      recursive: false,
      extensions: ['STL', '.3MF', 'stl'],
    });

    expect(response.statusCode).toBe(201);
    expect(response.json<Folder>()).toMatchObject({
      recursive: false,
      extensions: ['.stl', '.3mf'],
    });
  });

  it('rejects a folder that is already in the library', async () => {
    await addFolder({ path: root });

    const response = await addFolder({ path: root });

    expect(response.statusCode).toBe(409);
  });

  it('rejects paths that are not an existing absolute folder', async () => {
    const file = path.join(root, 'a.stl');
    writeFileSync(file, 'a');

    expect((await addFolder({ path: 'relative/folder' })).statusCode).toBe(400);
    expect((await addFolder({ path: path.join(root, 'does-not-exist') })).statusCode).toBe(400);
    expect((await addFolder({ path: file })).statusCode).toBe(400);
  });

  it('rejects malformed requests', async () => {
    expect((await addFolder({})).statusCode).toBe(400);
    expect((await addFolder({ path: root, extra: true })).statusCode).toBe(400);
    expect((await addFolder({ path: root, extensions: [] })).statusCode).toBe(400);
    expect((await addFolder({ path: root, extensions: ['st/l'] })).statusCode).toBe(400);
  });
});

describe('GET /api/folders', () => {
  it('lists the watched folders', async () => {
    const second = path.join(root, 'second');
    mkdirSync(second);
    await addFolder({ path: root });
    await addFolder({ path: second });

    const response = await app.inject({ method: 'GET', url: '/api/folders' });

    expect(response.statusCode).toBe(200);
    expect(response.json<{ folders: Folder[] }>().folders.map((f) => f.path)).toEqual([
      root,
      second,
    ]);
  });
});

describe('POST /api/scan and GET /api/models', () => {
  it('starts empty', async () => {
    const response = await app.inject({ method: 'GET', url: '/api/models' });

    expect(response.statusCode).toBe(200);
    expect(response.json<ModelsResponse>()).toEqual({ models: [] });
  });

  it('scans the watched folders and lists the models', async () => {
    writeFileSync(path.join(root, 'benchy.stl'), 'benchy');
    writeFileSync(path.join(root, 'readme.txt'), 'not a model');
    await addFolder({ path: root });

    const scan = await app.inject({ method: 'POST', url: '/api/scan' });
    const models = await app.inject({ method: 'GET', url: '/api/models' });

    expect(scan.statusCode).toBe(200);
    expect(scan.json<ScanResponse>().summary).toMatchObject({ added: 1, errors: [] });
    expect(models.json<ModelsResponse>().models).toMatchObject([
      {
        name: 'benchy.stl',
        status: 'present',
        source: 'scan',
        files: [{ name: 'benchy.stl', status: 'present' }],
      },
    ]);
  });

  it('lists a zip as one model, with the model files inside it as parts', async () => {
    writeFileSync(
      path.join(root, 'puzzle.zip'),
      makeZip({ 'one.stl': 'one', 'two.stl': 'twotwo', 'photo.png': 'png' }),
    );
    await addFolder({ path: root });

    const scan = await app.inject({ method: 'POST', url: '/api/scan' });
    const models = await app.inject({ method: 'GET', url: '/api/models' });

    expect(scan.json<ScanResponse>().summary).toMatchObject({ added: 1, errors: [] });
    const [model] = models.json<ModelsResponse>().models;
    expect(model).toMatchObject({ name: 'puzzle.zip', status: 'present', source: 'scan' });
    expect(model?.files).toHaveLength(1);
    expect(model?.files[0]?.parts.map(({ name, size }) => ({ name, size }))).toEqual([
      { name: 'one.stl', size: 3 },
      { name: 'two.stl', size: 6 },
    ]);
  });

  it('filters models by status', async () => {
    const file = path.join(root, 'a.stl');
    writeFileSync(file, 'a');
    writeFileSync(path.join(root, 'b.stl'), 'b');
    await addFolder({ path: root });
    await app.inject({ method: 'POST', url: '/api/scan' });
    unlinkSync(file);
    await app.inject({ method: 'POST', url: '/api/scan' });

    const missing = await app.inject({ method: 'GET', url: '/api/models?status=missing' });
    const present = await app.inject({ method: 'GET', url: '/api/models?status=present' });
    const all = await app.inject({ method: 'GET', url: '/api/models' });

    expect(missing.json<ModelsResponse>().models.map((m) => m.name)).toEqual(['a.stl']);
    expect(present.json<ModelsResponse>().models.map((m) => m.name)).toEqual(['b.stl']);
    expect(all.json<ModelsResponse>().models).toHaveLength(2);
  });

  it('rejects an unknown status filter', async () => {
    const response = await app.inject({ method: 'GET', url: '/api/models?status=bogus' });

    expect(response.statusCode).toBe(400);
  });
});

describe('auto-scan setting', () => {
  it('is on for a new folder unless it is turned off', async () => {
    expect((await addFolder({ path: root })).json<Folder>().autoScan).toBe(true);
    const second = path.join(root, 'second');
    mkdirSync(second);
    expect((await addFolder({ path: second, autoScan: false })).json<Folder>().autoScan).toBe(
      false,
    );
  });

  it('can be changed with PATCH', async () => {
    const folder = (await addFolder({ path: root })).json<Folder>();

    const response = await app.inject({
      method: 'PATCH',
      url: `/api/folders/${folder.id}`,
      payload: { autoScan: false },
    });

    expect(response.statusCode).toBe(200);
    expect(response.json<Folder>()).toMatchObject({ id: folder.id, autoScan: false });
    const folders = await app.inject({ method: 'GET', url: '/api/folders' });
    expect(folders.json<{ folders: Folder[] }>().folders[0]?.autoScan).toBe(false);
  });

  it('answers 404 for an unknown folder and 400 for a bad request', async () => {
    const folder = (await addFolder({ path: root })).json<Folder>();

    const patch = (url: string, payload: object) => app.inject({ method: 'PATCH', url, payload });

    expect((await patch('/api/folders/99', { autoScan: true })).statusCode).toBe(404);
    expect((await patch(`/api/folders/${folder.id}`, {})).statusCode).toBe(400);
    expect((await patch(`/api/folders/${folder.id}`, { autoScan: 'yes' })).statusCode).toBe(400);
    expect((await patch(`/api/folders/${folder.id}`, { autoScan: true, x: 1 })).statusCode).toBe(
      400,
    );
  });
});

describe('GET /api/folders counts', () => {
  it('counts the models in each folder and how many are missing', async () => {
    writeFileSync(path.join(root, 'a.stl'), 'a');
    writeFileSync(path.join(root, 'b.stl'), 'b');
    await addFolder({ path: root });
    await app.inject({ method: 'POST', url: '/api/scan' });
    unlinkSync(path.join(root, 'b.stl'));
    await app.inject({ method: 'POST', url: '/api/scan' });

    const response = await app.inject({ method: 'GET', url: '/api/folders' });

    expect(response.json<{ folders: Folder[] }>().folders[0]).toMatchObject({
      path: root,
      modelCount: 2,
      missingCount: 1,
    });
  });
});

describe('DELETE /api/folders/:id', () => {
  it('removes the folder and its models from the library, and leaves the files alone', async () => {
    const file = path.join(root, 'a.stl');
    writeFileSync(file, 'a');
    const folder = (await addFolder({ path: root })).json<Folder>();
    await app.inject({ method: 'POST', url: '/api/scan' });

    const response = await app.inject({
      method: 'DELETE',
      url: `/api/folders/${folder.id}`,
    });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ removedModels: 1 });
    expect(existsSync(file)).toBe(true);
    const folders = await app.inject({ method: 'GET', url: '/api/folders' });
    expect(folders.json<{ folders: Folder[] }>().folders).toEqual([]);
    const models = await app.inject({ method: 'GET', url: '/api/models' });
    expect(models.json<ModelsResponse>().models).toEqual([]);
  });

  it('also removes models that were already missing', async () => {
    const file = path.join(root, 'a.stl');
    writeFileSync(file, 'a');
    const folder = (await addFolder({ path: root })).json<Folder>();
    await app.inject({ method: 'POST', url: '/api/scan' });
    unlinkSync(file);
    await app.inject({ method: 'POST', url: '/api/scan' });

    const response = await app.inject({ method: 'DELETE', url: `/api/folders/${folder.id}` });

    expect(response.json()).toEqual({ removedModels: 1 });
    const models = await app.inject({ method: 'GET', url: '/api/models' });
    expect(models.json<ModelsResponse>().models).toEqual([]);
  });

  it('adds the models again as new ones when the folder is added back', async () => {
    writeFileSync(path.join(root, 'a.stl'), 'a');
    const folder = (await addFolder({ path: root })).json<Folder>();
    await app.inject({ method: 'POST', url: '/api/scan' });
    await app.inject({ method: 'DELETE', url: `/api/folders/${folder.id}` });

    await app.inject({ method: 'POST', url: '/api/scan' });
    const afterScan = await app.inject({ method: 'GET', url: '/api/models' });
    expect(afterScan.json<ModelsResponse>().models).toEqual([]);

    await addFolder({ path: root });
    const rescan = await app.inject({ method: 'POST', url: '/api/scan' });
    expect(rescan.json<ScanResponse>().summary).toMatchObject({ added: 1, restored: 0 });
  });

  it('keeps models that are also inside another watched folder', async () => {
    const inner = path.join(root, 'inner');
    mkdirSync(inner);
    writeFileSync(path.join(inner, 'a.stl'), 'a');
    writeFileSync(path.join(root, 'b.stl'), 'b');
    const outer = (await addFolder({ path: root })).json<Folder>();
    await addFolder({ path: inner });
    await app.inject({ method: 'POST', url: '/api/scan' });

    const response = await app.inject({
      method: 'DELETE',
      url: `/api/folders/${outer.id}`,
    });

    expect(response.json()).toEqual({ removedModels: 1 });
    const models = await app.inject({ method: 'GET', url: '/api/models' });
    expect(models.json<ModelsResponse>().models.map((m) => m.name)).toEqual(['a.stl']);
  });

  it('answers 404 for an unknown folder and 400 for a bad id', async () => {
    expect((await app.inject({ method: 'DELETE', url: '/api/folders/99' })).statusCode).toBe(404);
    expect((await app.inject({ method: 'DELETE', url: '/api/folders/abc' })).statusCode).toBe(400);
  });
});

describe('GET /api/browse', () => {
  function browse(folderPath?: string) {
    return app.inject({
      method: 'GET',
      url: '/api/browse',
      query: folderPath === undefined ? {} : { path: folderPath },
    });
  }

  it('lists only the sub-folders, sorted, without hidden ones', async () => {
    mkdirSync(path.join(root, 'beta'));
    mkdirSync(path.join(root, 'Alpha'));
    mkdirSync(path.join(root, '.hidden'));
    writeFileSync(path.join(root, 'model.stl'), 'a');

    const response = await browse(root);

    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({
      path: root,
      parent: path.dirname(root),
      folders: ['Alpha', 'beta'],
    });
  });

  it('starts in the home folder when no path is given', async () => {
    const response = await browse();

    expect(response.statusCode).toBe(200);
    expect(response.json<{ path: string }>().path).toBe(path.resolve(os.homedir()));
  });

  it('has no parent at the top of the file system', async () => {
    const top = path.parse(root).root;

    const response = await browse(top);

    expect(response.json<{ parent: string | null }>().parent).toBeNull();
  });

  it('rejects paths that are not an existing absolute folder', async () => {
    const file = path.join(root, 'a.stl');
    writeFileSync(file, 'a');

    expect((await browse('relative/folder')).statusCode).toBe(400);
    expect((await browse(path.join(root, 'nope'))).statusCode).toBe(400);
    expect((await browse(file)).statusCode).toBe(400);
  });
});
