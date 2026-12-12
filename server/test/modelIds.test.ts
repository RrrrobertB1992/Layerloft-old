import type { Folder, ModelsResponse } from '@layerloft/shared';
import Database from 'better-sqlite3';
import type { FastifyInstance } from 'fastify';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { buildServer } from '../src/app.js';
import { openDatabase } from '../src/db/database.js';
import { migrations } from '../src/db/migrations.js';

let app: FastifyInstance;
let root: string;

beforeEach(() => {
  app = buildServer({ openForTests: true, db: openDatabase(':memory:') });
  root = mkdtempSync(path.join(tmpdir(), 'layerloft-model-ids-'));
  writeFileSync(path.join(root, 'cone.stl'), 'solid cone\nendsolid cone\n');
  writeFileSync(path.join(root, 'print.gcode'), 'G28\n');
});

afterEach(async () => {
  await app.close();
  rmSync(root, { recursive: true, force: true });
});

async function addFolder(): Promise<Folder> {
  const added = await app.inject({
    method: 'POST',
    url: '/api/folders',
    payload: { path: root, autoScan: false },
  });
  await app.inject({ method: 'POST', url: '/api/scan' });
  return added.json<Folder>();
}

async function ids(): Promise<{ models: number[]; files: number[] }> {
  const { models } = (
    await app.inject({ method: 'GET', url: '/api/models' })
  ).json<ModelsResponse>();
  return {
    models: models.map((model) => model.id).sort((a, b) => a - b),
    files: models.flatMap((model) => model.files.map((file) => file.id)).sort((a, b) => a - b),
  };
}

describe('model ids', () => {
  it('are never given twice, so an old link never opens another model', async () => {
    const folder = await addFolder();
    const before = await ids();
    expect(before.models).toHaveLength(2);

    // Dropping G-code removes the newest model, then bringing it back adds it again.
    await app.inject({
      method: 'PATCH',
      url: `/api/folders/${folder.id}`,
      payload: { extensions: ['.stl'] },
    });
    await app.inject({
      method: 'PATCH',
      url: `/api/folders/${folder.id}`,
      payload: { extensions: ['.stl', '.gcode'] },
    });
    await app.inject({ method: 'POST', url: '/api/scan' });
    const after = await ids();
    expect(after.models).toHaveLength(2);
    expect(Math.max(...after.models)).toBeGreaterThan(Math.max(...before.models));
    expect(Math.max(...after.files)).toBeGreaterThan(Math.max(...before.files));

    // Removing the folder and adding it again gives every model a new id.
    await app.inject({ method: 'DELETE', url: `/api/folders/${folder.id}` });
    await addFolder();
    const again = await ids();
    expect(Math.min(...again.models)).toBeGreaterThan(Math.max(...after.models));
    expect(Math.min(...again.files)).toBeGreaterThan(Math.max(...after.files));
  });

  it('continue after the highest id of a library made before this change', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'layerloft-model-ids-db-'));
    const file = path.join(dir, 'library.db');
    try {
      const raw = new Database(file);
      raw.pragma('foreign_keys = ON');
      for (const [index, sql] of migrations.slice(0, 10).entries()) {
        raw.exec(sql);
        raw.pragma(`user_version = ${index + 1}`);
      }
      raw.exec(`
        INSERT INTO models (id, name, status, source, first_seen_at, last_seen_at)
          VALUES (7, 'a.stl', 'present', 'scan', 'x', 'x');
        INSERT INTO model_files (id, model_id, path, name, size, mtime_ms, hash, status)
          VALUES (12, 7, '/m/a.stl', 'a.stl', 1, 1, 'h', 'present');
      `);
      raw.close();

      const db = openDatabase(file);
      expect(db.prepare('SELECT name, last FROM id_counters ORDER BY name').all()).toEqual([
        { name: 'model_files', last: 12 },
        { name: 'models', last: 7 },
      ]);
      db.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
