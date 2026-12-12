import type {
  Folder,
  Model,
  ModelsResponse,
  ModelTagsResponse,
  Tag,
  TagsResponse,
} from '@layerloft/shared';
import type { FastifyInstance } from 'fastify';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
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
  root = mkdtempSync(path.join(tmpdir(), 'layerloft-tags-'));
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
  return models();
}

async function models(): Promise<Model[]> {
  return (await app.inject({ method: 'GET', url: '/api/models' })).json<ModelsResponse>().models;
}

const tags = async () =>
  (await app.inject({ method: 'GET', url: '/api/tags' })).json<TagsResponse>().tags;

const makeTag = (name: string) =>
  app.inject({ method: 'POST', url: '/api/tags', payload: { name } });

const tagModel = (id: number, name: string) =>
  app.inject({ method: 'POST', url: `/api/models/${id}/tags`, payload: { name } });

describe('tags', () => {
  it('starts with none, and makes, lists, renames and deletes them', async () => {
    expect(await tags()).toEqual([]);

    const made = await makeTag('  Cos   play ');
    expect(made.statusCode).toBe(201);
    const tag = made.json<Tag>();
    expect(tag.name).toBe('Cos play');
    await makeTag('Calibration');

    expect((await tags()).map((entry) => [entry.name, entry.modelCount])).toEqual([
      ['Calibration', 0],
      ['Cos play', 0],
    ]);

    const renamed = await app.inject({
      method: 'PATCH',
      url: `/api/tags/${tag.id}`,
      payload: { name: 'Costumes' },
    });
    expect(renamed.json<Tag>()).toEqual({ id: tag.id, name: 'Costumes' });

    const removed = await app.inject({ method: 'DELETE', url: `/api/tags/${tag.id}` });
    expect(removed.json()).toEqual({ modelCount: 0 });
    expect((await tags()).map((entry) => entry.name)).toEqual(['Calibration']);
  });

  it('treats names that differ only in upper and lower case as the same tag', async () => {
    await makeTag('Cosplay');
    expect((await makeTag('cosplay')).statusCode).toBe(409);
    const other = (await makeTag('Signs')).json<Tag>();
    const clash = await app.inject({
      method: 'PATCH',
      url: `/api/tags/${other.id}`,
      payload: { name: 'COSPLAY' },
    });
    expect(clash.statusCode).toBe(409);
    // Changing only the case of its own name is fine.
    const own = await app.inject({
      method: 'PATCH',
      url: `/api/tags/${other.id}`,
      payload: { name: 'SIGNS' },
    });
    expect(own.json<Tag>().name).toBe('SIGNS');
  });

  it('refuses names that are empty, too long, or have control characters', async () => {
    for (const name of ['', '   ', 'x'.repeat(41), 'bell\u0007', 'nul\u0000']) {
      expect((await makeTag(name)).statusCode).toBe(400);
    }
    expect((await makeTag('x'.repeat(40))).statusCode).toBe(201);
    // A line break counts as a space.
    expect((await makeTag('two\nlines')).json<Tag>().name).toBe('two lines');
    expect((await app.inject({ method: 'POST', url: '/api/tags', payload: {} })).statusCode).toBe(
      400,
    );
  });

  it('answers 404 for a tag that does not exist', async () => {
    expect(
      (await app.inject({ method: 'PATCH', url: '/api/tags/99', payload: { name: 'A' } }))
        .statusCode,
    ).toBe(404);
    expect((await app.inject({ method: 'DELETE', url: '/api/tags/99' })).statusCode).toBe(404);
  });
});

describe('tags on models', () => {
  async function oneModel(): Promise<Model> {
    writeFileSync(path.join(library, 'cone.stl'), 'solid cone');
    return (await scanLibrary())[0]!;
  }

  it('puts a tag on a model, making it if it is new, and shows it in the model list', async () => {
    const model = await oneModel();
    expect(model.tags).toEqual([]);

    const response = await tagModel(model.id, 'Signs');
    expect(response.statusCode).toBe(200);
    expect(response.json<ModelTagsResponse>().tags.map((tag) => tag.name)).toEqual(['Signs']);

    expect((await models())[0]!.tags.map((tag) => tag.name)).toEqual(['Signs']);
    expect((await tags())[0]).toMatchObject({ name: 'Signs', modelCount: 1 });
  });

  it('reuses an existing tag whatever its case, and does not add it twice', async () => {
    const model = await oneModel();
    await makeTag('Signs');
    await tagModel(model.id, 'signs');
    const again = await tagModel(model.id, 'SIGNS');

    expect(again.json<ModelTagsResponse>().tags.map((tag) => tag.name)).toEqual(['Signs']);
    expect(await tags()).toHaveLength(1);
  });

  it('lists the tags of a model sorted by name', async () => {
    const model = await oneModel();
    await tagModel(model.id, 'zebra');
    await tagModel(model.id, 'Apple');
    const response = await tagModel(model.id, 'mango');
    expect(response.json<ModelTagsResponse>().tags.map((tag) => tag.name)).toEqual([
      'Apple',
      'mango',
      'zebra',
    ]);
  });

  it('takes a tag off a model and keeps the tag', async () => {
    const model = await oneModel();
    const [tag] = (await tagModel(model.id, 'Signs')).json<ModelTagsResponse>().tags;
    const removed = await app.inject({
      method: 'DELETE',
      url: `/api/models/${model.id}/tags/${tag!.id}`,
    });
    expect(removed.json<ModelTagsResponse>().tags).toEqual([]);
    expect((await models())[0]!.tags).toEqual([]);
    expect((await tags())[0]).toMatchObject({ name: 'Signs', modelCount: 0 });
  });

  it('deleting a tag takes it off its models and says how many had it', async () => {
    const model = await oneModel();
    const [tag] = (await tagModel(model.id, 'Signs')).json<ModelTagsResponse>().tags;
    const removed = await app.inject({ method: 'DELETE', url: `/api/tags/${tag!.id}` });
    expect(removed.json()).toEqual({ modelCount: 1 });
    expect((await models())[0]!.tags).toEqual([]);
  });

  it('refuses samples and models that do not exist, and creates nothing for them', async () => {
    writeFileSync(path.join(samples, 'sample.stl'), 'solid sample');
    const sample = (await app.inject({ method: 'GET', url: '/api/samples' })).json<{
      samples: Model[];
    }>().samples[0]!;
    expect(sample.tags).toEqual([]);
    expect((await tagModel(sample.id, 'Signs')).statusCode).toBe(404);
    expect((await tagModel(12345, 'Signs')).statusCode).toBe(404);
    expect(
      (await app.inject({ method: 'DELETE', url: `/api/models/${sample.id}/tags/1` })).statusCode,
    ).toBe(404);
    expect(await tags()).toEqual([]);
  });

  it('keeps the tags of a model whose file goes missing, and when it comes back', async () => {
    const model = await oneModel();
    await tagModel(model.id, 'Signs');
    const file = path.join(library, 'cone.stl');
    const content = readFileSync(file);
    unlinkSync(file);
    await app.inject({ method: 'POST', url: '/api/scan' });
    expect((await models())[0]).toMatchObject({ status: 'missing' });
    expect((await models())[0]!.tags.map((tag) => tag.name)).toEqual(['Signs']);

    writeFileSync(file, content);
    await app.inject({ method: 'POST', url: '/api/scan' });
    expect((await models())[0]).toMatchObject({ id: model.id, status: 'present' });
    expect((await models())[0]!.tags.map((tag) => tag.name)).toEqual(['Signs']);
  });

  it('never changes the model file', async () => {
    const model = await oneModel();
    const file = path.join(library, 'cone.stl');
    await tagModel(model.id, 'Signs');
    expect(readFileSync(file, 'utf8')).toBe('solid cone');
  });

  it('removes the links, not the tags, when a folder is removed from the library', async () => {
    const model = await oneModel();
    await tagModel(model.id, 'Signs');
    const [folder] = (await app.inject({ method: 'GET', url: '/api/folders' })).json<{
      folders: Folder[];
    }>().folders;
    await app.inject({ method: 'DELETE', url: `/api/folders/${folder!.id}` });
    expect(await models()).toEqual([]);
    expect((await tags())[0]).toMatchObject({ name: 'Signs', modelCount: 0 });
  });
});
