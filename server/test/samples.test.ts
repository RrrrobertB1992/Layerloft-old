import type { SamplesResponse } from '@layerloft/shared';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { buildServer } from '../src/app.js';
import { openDatabase } from '../src/db/database.js';
import { listSamples } from '../src/library/samples.js';
import { makeZip } from './helpers/zip.js';

let root: string;

beforeEach(() => {
  root = mkdtempSync(path.join(tmpdir(), 'layerloft-samples-'));
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

describe('listSamples', () => {
  it('lists model and zip files with negative ids, sorted by name', async () => {
    writeFileSync(path.join(root, 'b.stl'), 'solid b');
    writeFileSync(path.join(root, 'a.3MF'), 'a');
    writeFileSync(path.join(root, 'parts.zip'), 'zip');
    writeFileSync(path.join(root, 'README.md'), 'not a model');
    mkdirSync(path.join(root, 'folder.stl'));

    const samples = await listSamples(root);

    expect(samples.map((s) => [s.id, s.name])).toEqual([
      [-1, 'a.3MF'],
      [-2, 'b.stl'],
      [-3, 'parts.zip'],
    ]);
    expect(samples[1]).toMatchObject({
      source: 'sample',
      status: 'present',
      size: 7,
      missingSince: null,
      path: path.join(root, 'b.stl'),
    });
    expect(samples[1]?.hash).toMatch(/^[0-9a-f]{64}$/);
    expect(samples[1]?.files).toEqual([
      {
        id: -2,
        path: path.join(root, 'b.stl'),
        name: 'b.stl',
        size: 7,
        mtimeMs: samples[1]?.mtimeMs,
        hash: samples[1]?.hash,
        status: 'present',
        missingSince: null,
        parts: [],
      },
    ]);
  });

  it('lists the model files inside a sample zip, with negative ids', async () => {
    writeFileSync(
      path.join(root, 'parts.zip'),
      makeZip({ 'lid.stl': 'lid', 'base.stl': 'base!', 'photo.png': 'png' }),
    );

    const [sample] = await listSamples(root);

    const parts = sample?.files[0]?.parts ?? [];
    expect(parts.map(({ name, size }) => ({ name, size }))).toEqual([
      { name: 'base.stl', size: 5 },
      { name: 'lid.stl', size: 3 },
    ]);
    expect(parts.every((part) => part.id < 0)).toBe(true);
    expect(new Set(parts.map((part) => part.id)).size).toBe(2);
  });

  it('has no samples when the folder does not exist', async () => {
    expect(await listSamples(path.join(root, 'nope'))).toEqual([]);
  });
});

describe('GET /api/samples', () => {
  it('returns the samples without putting them in the library', async () => {
    writeFileSync(path.join(root, 'cone.stl'), 'solid cone');
    const app = buildServer({ openForTests: true, db: openDatabase(':memory:'), samplesDir: root });

    const samples = await app.inject({ method: 'GET', url: '/api/samples' });
    const models = await app.inject({ method: 'GET', url: '/api/models' });

    expect(samples.json<SamplesResponse>().samples.map((s) => s.name)).toEqual(['cone.stl']);
    expect(models.json<{ models: unknown[] }>().models).toEqual([]);
    await app.close();
  });

  it('returns no samples when no samples folder is set', async () => {
    const app = buildServer({ openForTests: true, db: openDatabase(':memory:') });

    const response = await app.inject({ method: 'GET', url: '/api/samples' });

    expect(response.json()).toEqual({ samples: [] });
    await app.close();
  });
});

describe('serving the web UI', () => {
  it('serves the built UI at / and keeps /api working', async () => {
    writeFileSync(path.join(root, 'index.html'), '<h1>Layerloft UI</h1>');
    const app = buildServer({ openForTests: true, db: openDatabase(':memory:'), webDir: root });

    const page = await app.inject({ method: 'GET', url: '/' });
    const health = await app.inject({ method: 'GET', url: '/api/health' });
    const unknown = await app.inject({ method: 'GET', url: '/api/nope' });

    expect(page.statusCode).toBe(200);
    expect(page.body).toContain('Layerloft UI');
    expect(health.statusCode).toBe(200);
    expect(unknown.statusCode).toBe(404);
    await app.close();
  });

  it('starts without a UI when the folder does not exist', async () => {
    const app = buildServer({
      openForTests: true,
      db: openDatabase(':memory:'),
      webDir: path.join(root, 'nope'),
    });

    const page = await app.inject({ method: 'GET', url: '/' });

    expect(page.statusCode).toBe(404);
    await app.close();
  });
});
