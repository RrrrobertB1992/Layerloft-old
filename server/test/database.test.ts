import Database from 'better-sqlite3';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { migrate, openDatabase } from '../src/db/database.js';
import { migrations } from '../src/db/migrations.js';

let dir: string;

beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), 'layerloft-db-'));
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe('openDatabase', () => {
  it('creates the schema and records the migration version', () => {
    const db = openDatabase(':memory:');

    const tables = db
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name")
      .all() as { name: string }[];
    expect(tables.map((table) => table.name)).toEqual([
      'file_info',
      'file_pictures',
      'folders',
      'id_counters',
      'model_files',
      'model_parts',
      'model_tags',
      'models',
      'part_info',
      'part_pictures',
      'sessions',
      'settings',
      'tags',
    ]);
    expect(db.pragma('user_version', { simple: true })).toBe(migrations.length);

    db.close();
  });

  it('keeps existing data when a database is opened again', () => {
    const file = path.join(dir, 'library.db');
    const first = openDatabase(file);
    first
      .prepare(
        `INSERT INTO folders (path, recursive, extensions, created_at) VALUES ('/models', 1, '.stl', 'now')`,
      )
      .run();
    first.close();

    const second = openDatabase(file);

    expect(second.prepare('SELECT path FROM folders').all()).toEqual([{ path: '/models' }]);
    second.close();
  });

  it('is safe to migrate more than once', () => {
    const db = openDatabase(':memory:');

    expect(() => migrate(db)).not.toThrow();
    expect(db.pragma('user_version', { simple: true })).toBe(migrations.length);

    db.close();
  });

  it('refuses a database created by a newer version of Layerloft', () => {
    const file = path.join(dir, 'newer.db');
    const raw = new Database(file);
    raw.pragma(`user_version = ${migrations.length + 1}`);
    raw.close();

    expect(() => openDatabase(file)).toThrow('newer version of Layerloft');
  });
});

describe('migration 2 (auto-scan)', () => {
  it('turns auto-scan off for folders that already existed', () => {
    const db = new Database(':memory:');
    db.exec(migrations[0] as string);
    db.pragma('user_version = 1');
    db.prepare(
      `INSERT INTO folders (path, recursive, extensions, created_at)
       VALUES ('/models', 1, '.stl', '2026-12-01T00:00:00.000Z')`,
    ).run();

    migrate(db);

    expect(db.prepare('SELECT auto_scan FROM folders').get()).toEqual({ auto_scan: 0 });
    expect(db.pragma('user_version', { simple: true })).toBe(migrations.length);
    db.close();
  });
});

describe('migration 3 (model files)', () => {
  it('turns every existing model into a model with one file and keeps its id', () => {
    const raw = new Database(':memory:');
    raw.pragma('foreign_keys = ON');
    for (const [index, sql] of migrations.slice(0, 2).entries()) {
      raw.exec(sql);
      raw.pragma(`user_version = ${index + 1}`);
    }
    const insert = raw.prepare(
      `INSERT INTO models
         (id, path, name, size, mtime_ms, hash, status, source, first_seen_at, last_seen_at, missing_since)
       VALUES (?, ?, ?, ?, ?, ?, ?, 'scan', 'first', 'last', ?)`,
    );
    insert.run(4, '/models/a.stl', 'a.stl', 10, 1000, 'hash-a', 'present', null);
    insert.run(9, '/models/b.stl', 'b.stl', 20, 2000, 'hash-b', 'missing', 'gone-at');

    migrate(raw);

    expect(raw.pragma('user_version', { simple: true })).toBe(migrations.length);
    expect(raw.prepare('SELECT * FROM models ORDER BY id').all()).toEqual([
      {
        id: 4,
        name: 'a.stl',
        status: 'present',
        source: 'scan',
        first_seen_at: 'first',
        last_seen_at: 'last',
        missing_since: null,
        notes: '',
      },
      {
        id: 9,
        name: 'b.stl',
        status: 'missing',
        source: 'scan',
        first_seen_at: 'first',
        last_seen_at: 'last',
        missing_since: 'gone-at',
        notes: '',
      },
    ]);
    expect(raw.prepare('SELECT * FROM model_files ORDER BY id').all()).toEqual([
      {
        id: 4,
        model_id: 4,
        path: '/models/a.stl',
        name: 'a.stl',
        size: 10,
        mtime_ms: 1000,
        hash: 'hash-a',
        status: 'present',
        missing_since: null,
      },
      {
        id: 9,
        model_id: 9,
        path: '/models/b.stl',
        name: 'b.stl',
        size: 20,
        mtime_ms: 2000,
        hash: 'hash-b',
        status: 'missing',
        missing_since: 'gone-at',
      },
    ]);
    expect(raw.pragma('foreign_key_check')).toEqual([]);

    // The file rows still point at the rebuilt models table.
    raw.prepare('DELETE FROM models WHERE id = 4').run();
    expect(raw.prepare('SELECT id FROM model_files').all()).toEqual([{ id: 9 }]);

    raw.close();
  });
});

describe('migration 4 (zip models)', () => {
  it('adds .zip to existing folders that lack it, and leaves the others alone', () => {
    const raw = new Database(':memory:');
    raw.pragma('foreign_keys = ON');
    for (const [index, sql] of migrations.slice(0, 3).entries()) {
      raw.exec(sql);
      raw.pragma(`user_version = ${index + 1}`);
    }
    const insert = raw.prepare(
      `INSERT INTO folders (path, recursive, extensions, created_at) VALUES (?, 1, ?, 'now')`,
    );
    insert.run('/a', '.stl,.3mf');
    insert.run('/b', '.stl,.zip,.obj');
    insert.run('/c', '.zip');
    insert.run('/d', '.stl,.myzip');

    migrate(raw);

    expect(raw.pragma('user_version', { simple: true })).toBe(migrations.length);
    expect(raw.prepare('SELECT path, extensions FROM folders ORDER BY path').all()).toEqual([
      // Later migrations run too, so .gcode is added after .zip.
      { path: '/a', extensions: '.stl,.3mf,.zip,.gcode' },
      { path: '/b', extensions: '.stl,.zip,.obj,.gcode' },
      { path: '/c', extensions: '.zip,.gcode' },
      { path: '/d', extensions: '.stl,.myzip,.zip,.gcode' },
    ]);

    raw.close();
  });

  it('removes the parts of a file when the file is removed', () => {
    const db = openDatabase(':memory:');
    db.prepare(
      `INSERT INTO models (id, name, status, source, first_seen_at, last_seen_at)
       VALUES (1, 'p.zip', 'present', 'scan', 'x', 'x')`,
    ).run();
    db.prepare(
      `INSERT INTO model_files (id, model_id, path, name, size, mtime_ms, hash, status)
       VALUES (1, 1, '/p.zip', 'p.zip', 1, 1, 'h', 'present')`,
    ).run();
    db.prepare(`INSERT INTO model_parts (file_id, name, size) VALUES (1, 'a.stl', 5)`).run();

    db.prepare('DELETE FROM models WHERE id = 1').run();

    expect(db.prepare('SELECT * FROM model_parts').all()).toEqual([]);
    db.close();
  });
});

describe('migration 9 (G-code files)', () => {
  it('adds .gcode to existing folders that lack it, and leaves the others alone', () => {
    const raw = new Database(':memory:');
    raw.pragma('foreign_keys = ON');
    for (const [index, sql] of migrations.slice(0, 8).entries()) {
      raw.exec(sql);
      raw.pragma(`user_version = ${index + 1}`);
    }
    const insert = raw.prepare(
      `INSERT INTO folders (path, recursive, extensions, created_at) VALUES (?, 1, ?, 'now')`,
    );
    insert.run('/a', '.stl,.3mf,.zip');
    insert.run('/b', '.gcode,.stl');
    insert.run('/c', '.stl,.gcodex');

    migrate(raw);

    expect(raw.pragma('user_version', { simple: true })).toBe(migrations.length);
    expect(raw.prepare('SELECT path, extensions FROM folders ORDER BY path').all()).toEqual([
      { path: '/a', extensions: '.stl,.3mf,.zip,.gcode' },
      { path: '/b', extensions: '.gcode,.stl' },
      { path: '/c', extensions: '.stl,.gcodex,.gcode' },
    ]);
    raw.close();
  });
});
