import type { Folder, Model, ModelsResponse, NotesResponse } from '@layerloft/shared';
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
  root = mkdtempSync(path.join(tmpdir(), 'layerloft-notes-'));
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

async function models(): Promise<Model[]> {
  return (await app.inject({ method: 'GET', url: '/api/models' })).json<ModelsResponse>().models;
}

async function oneModel(): Promise<Model> {
  writeFileSync(path.join(library, 'cone.stl'), 'solid cone');
  const added = await app.inject({
    method: 'POST',
    url: '/api/folders',
    payload: { path: library },
  });
  expect(added.json<Folder>().path).toBe(library);
  await app.inject({ method: 'POST', url: '/api/scan' });
  return (await models())[0]!;
}

const getNote = (id: number) => app.inject({ method: 'GET', url: `/api/models/${id}/notes` });
const putNote = (id: number, notes: unknown) =>
  app.inject({ method: 'PUT', url: `/api/models/${id}/notes`, payload: { notes } });

describe('notes', () => {
  it('starts with no note, and saves and reads one', async () => {
    const model = await oneModel();
    expect(model.hasNotes).toBe(false);
    expect((await getNote(model.id)).json<NotesResponse>()).toEqual({ notes: '' });

    const saved = await putNote(model.id, 'Prints best at 0.12 mm.');
    expect(saved.statusCode).toBe(200);
    expect(saved.json<NotesResponse>().notes).toBe('Prints best at 0.12 mm.');
    expect((await getNote(model.id)).json<NotesResponse>().notes).toBe('Prints best at 0.12 mm.');
  });

  it('only says whether a model has a note in the model list, not what it says', async () => {
    const model = await oneModel();
    await putNote(model.id, 'secret settings');
    const [listed] = await models();
    expect(listed!.hasNotes).toBe(true);
    expect(JSON.stringify(listed)).not.toContain('secret settings');
  });

  it('keeps the text as typed, with line breaks and the marks of formatting', async () => {
    const model = await oneModel();
    const text =
      '**Settings**\r\n- 0.12 mm\r\n  - indented\n1. first\n<b>not html</b> [link](http://x)';
    const saved = await putNote(model.id, `\n  ${text}  \n\n`);
    expect(saved.json<NotesResponse>().notes).toBe(text.replace(/\r\n/g, '\n'));
  });

  it('removes the note when an empty one is saved', async () => {
    const model = await oneModel();
    await putNote(model.id, 'something');
    expect((await putNote(model.id, '  \n ')).json<NotesResponse>().notes).toBe('');
    expect((await models())[0]!.hasNotes).toBe(false);
  });

  it('allows 1,000 characters and refuses more, or control characters', async () => {
    const model = await oneModel();
    expect((await putNote(model.id, 'x'.repeat(1000))).statusCode).toBe(200);
    expect((await putNote(model.id, 'x'.repeat(1001))).statusCode).toBe(400);
    expect((await putNote(model.id, 'bell\u0007')).statusCode).toBe(400);
    expect((await putNote(model.id, 'nul\u0000')).statusCode).toBe(400);
    expect((await putNote(model.id, 'tab\tand\nline')).statusCode).toBe(200);
    expect((await putNote(model.id, { text: 'x' })).statusCode).toBe(400);
    expect((await getNote(model.id)).json<NotesResponse>().notes).toBe('tab\tand\nline');
  });

  it('keeps the old note when a new one is refused', async () => {
    const model = await oneModel();
    await putNote(model.id, 'keep me');
    await putNote(model.id, 'x'.repeat(1001));
    expect((await getNote(model.id)).json<NotesResponse>().notes).toBe('keep me');
  });

  it('answers 404 for samples and models that do not exist', async () => {
    writeFileSync(path.join(samples, 'sample.stl'), 'solid sample');
    const sample = (await app.inject({ method: 'GET', url: '/api/samples' })).json<{
      samples: Model[];
    }>().samples[0]!;
    expect(sample.hasNotes).toBe(false);
    for (const id of [sample.id, 999]) {
      expect((await getNote(id)).statusCode).toBe(404);
      expect((await putNote(id, 'hello')).statusCode).toBe(404);
    }
  });

  it('keeps the note of a model whose file goes missing, and when it comes back', async () => {
    const model = await oneModel();
    await putNote(model.id, 'remember me');
    const file = path.join(library, 'cone.stl');
    const content = readFileSync(file);
    unlinkSync(file);
    await app.inject({ method: 'POST', url: '/api/scan' });
    expect((await models())[0]).toMatchObject({ status: 'missing', hasNotes: true });
    expect((await getNote(model.id)).json<NotesResponse>().notes).toBe('remember me');

    writeFileSync(file, content);
    await app.inject({ method: 'POST', url: '/api/scan' });
    expect((await models())[0]).toMatchObject({ id: model.id, status: 'present', hasNotes: true });
  });

  it('never changes the model file', async () => {
    const model = await oneModel();
    await putNote(model.id, 'hello');
    expect(readFileSync(path.join(library, 'cone.stl'), 'utf8')).toBe('solid cone');
  });
});

describe('GET /api/notes', () => {
  it('lists only the models that have a note', async () => {
    writeFileSync(path.join(library, 'a.stl'), 'solid a');
    writeFileSync(path.join(library, 'b.stl'), 'solid b');
    await app.inject({ method: 'POST', url: '/api/folders', payload: { path: library } });
    await app.inject({ method: 'POST', url: '/api/scan' });
    const [a, b] = await models();
    expect((await app.inject({ method: 'GET', url: '/api/notes' })).json()).toEqual({ notes: [] });
    await putNote(b!.id, 'print slowly');
    const listed = await app.inject({ method: 'GET', url: '/api/notes' });
    expect(listed.statusCode).toBe(200);
    expect(listed.json()).toEqual({ notes: [{ id: b!.id, notes: 'print slowly' }] });
    await putNote(b!.id, '');
    expect((await app.inject({ method: 'GET', url: '/api/notes' })).json()).toEqual({ notes: [] });
    expect(a).toBeDefined();
  });
});
