import type {
  Folder,
  ModelsResponse,
  ScanResponse,
  TagsResponse,
  UpdateFolderResponse,
} from '@layerloft/shared';
import type { FastifyInstance } from 'fastify';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { buildServer } from '../src/app.js';
import { openDatabase } from '../src/db/database.js';
import { makeZip } from './helpers/zip.js';

let app: FastifyInstance;
let root: string;
let folder: Folder;

const STL = 'solid x\nendsolid x\n';

beforeEach(async () => {
  app = buildServer({ openForTests: true, db: openDatabase(':memory:') });
  root = mkdtempSync(path.join(tmpdir(), 'layerloft-folder-options-'));
  mkdirSync(path.join(root, 'deep'));
  writeFileSync(path.join(root, 'top.stl'), STL);
  writeFileSync(path.join(root, 'cone.obj'), 'v 0 0 0\n');
  writeFileSync(path.join(root, 'deep', 'sub.stl'), `${STL}a`);
  writeFileSync(path.join(root, 'pieces.zip'), makeZip({ 'a.stl': STL, 'b.stl': `${STL}b` }));
  const added = await app.inject({
    method: 'POST',
    url: '/api/folders',
    payload: { path: root, autoScan: false },
  });
  folder = added.json<Folder>();
  await scan();
});

afterEach(async () => {
  await app.close();
  rmSync(root, { recursive: true, force: true });
});

const scan = () => app.inject({ method: 'POST', url: '/api/scan' });
const patch = (payload: object, id = folder.id) =>
  app.inject({ method: 'PATCH', url: `/api/folders/${id}`, payload });

async function names(): Promise<string[]> {
  const response = await app.inject({ method: 'GET', url: '/api/models' });
  return response
    .json<ModelsResponse>()
    .models.map((model) => model.name)
    .sort();
}

describe('changing the options of a folder', () => {
  it('starts with everything found', async () => {
    expect(await names()).toEqual(['cone.obj', 'pieces.zip', 'sub.stl', 'top.stl']);
  });

  it('changes include subfolders, and removes the models of the subfolders', async () => {
    const response = await patch({ recursive: false });

    expect(response.statusCode).toBe(200);
    expect(response.json<UpdateFolderResponse>()).toMatchObject({
      recursive: false,
      removedModels: 1,
      modelCount: 3,
    });
    expect(await names()).toEqual(['cone.obj', 'pieces.zip', 'top.stl']);
    // The file is still on disk, and a scan does not bring it back.
    expect(existsSync(path.join(root, 'deep', 'sub.stl'))).toBe(true);
    await scan();
    expect(await names()).toEqual(['cone.obj', 'pieces.zip', 'top.stl']);
  });

  it('brings the models back as new ones when the option is turned on again', async () => {
    await patch({ recursive: false });
    expect((await patch({ recursive: true })).json<UpdateFolderResponse>().removedModels).toBe(0);
    await scan();
    expect(await names()).toEqual(['cone.obj', 'pieces.zip', 'sub.stl', 'top.stl']);
  });

  it('changes the file types, including zips and their models', async () => {
    const response = await patch({ extensions: ['STL', '.obj'] });

    expect(response.json<UpdateFolderResponse>()).toMatchObject({
      extensions: ['.stl', '.obj'],
      removedModels: 1,
    });
    expect(await names()).toEqual(['cone.obj', 'sub.stl', 'top.stl']);
    await scan();
    expect(await names()).toEqual(['cone.obj', 'sub.stl', 'top.stl']);
  });

  it('takes the tags and notes with a removed model, and keeps them on the others', async () => {
    const models = (await app.inject({ method: 'GET', url: '/api/models' })).json<ModelsResponse>()
      .models;
    const top = models.find((model) => model.name === 'top.stl')!;
    const sub = models.find((model) => model.name === 'sub.stl')!;
    for (const model of [top, sub]) {
      await app.inject({
        method: 'POST',
        url: `/api/models/${model.id}/tags`,
        payload: { name: 'Keep' },
      });
    }
    await patch({ recursive: false });

    const tags = (await app.inject({ method: 'GET', url: '/api/tags' })).json<TagsResponse>().tags;
    expect(tags).toMatchObject([{ name: 'Keep', modelCount: 1 }]);
    const left = (await app.inject({ method: 'GET', url: '/api/models' })).json<ModelsResponse>();
    expect(left.models.find((model) => model.name === 'top.stl')?.id).toBe(top.id);
  });

  it('does not remove a model that another watched folder still scans', async () => {
    const other = (
      await app.inject({
        method: 'POST',
        url: '/api/folders',
        payload: { path: path.join(root, 'deep'), autoScan: false },
      })
    ).json<Folder>();
    expect(other.id).not.toBe(folder.id);

    const response = await patch({ recursive: false });

    expect(response.json<UpdateFolderResponse>().removedModels).toBe(0);
    expect(await names()).toContain('sub.stl');
  });

  it('only counts with dryRun, and changes nothing', async () => {
    const response = await patch({ recursive: false, extensions: ['.stl'], dryRun: true });

    expect(response.statusCode).toBe(200);
    expect(response.json<UpdateFolderResponse>()).toMatchObject({
      recursive: true,
      extensions: ['.stl', '.3mf', '.obj', '.step', '.stp', '.zip', '.gcode'],
      removedModels: 3,
    });
    expect(await names()).toEqual(['cone.obj', 'pieces.zip', 'sub.stl', 'top.stl']);
  });

  it('still turns auto-scan on and off, with nothing removed', async () => {
    const response = await patch({ autoScan: true });

    expect(response.json<UpdateFolderResponse>()).toMatchObject({
      autoScan: true,
      removedModels: 0,
    });
    expect(await names()).toHaveLength(4);
    expect((await scan()).json<ScanResponse>().summary.added).toBe(0);
  });

  it('refuses bad requests', async () => {
    expect((await patch({})).statusCode).toBe(400);
    expect((await patch({ extensions: [] })).statusCode).toBe(400);
    expect((await patch({ extensions: ['bad/ext'] })).statusCode).toBe(400);
    expect((await patch({ recursive: 'no' })).statusCode).toBe(400);
    expect((await patch({ colour: 1 })).statusCode).toBe(400);
    expect((await patch({ recursive: false }, 99)).statusCode).toBe(404);
  });
});
