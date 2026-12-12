import type { Folder } from '@layerloft/shared';
import type { FastifyInstance } from 'fastify';
import Database from 'better-sqlite3';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { buildServer } from '../src/app.js';
import { migrate, openDatabase, type Db } from '../src/db/database.js';
import { migrations } from '../src/db/migrations.js';
import { RescanSchedule } from '../src/library/rescanSchedule.js';
import { addFolder, updateFolder } from '../src/library/repository.js';

const MINUTE = 60_000;

let db: Db;

beforeEach(() => {
  db = openDatabase(':memory:');
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-12-12T10:00:00.000Z'));
});

afterEach(() => {
  vi.useRealTimers();
  db.close();
});

function folder(name: string, rescanMinutes: number | null): Folder {
  const added = addFolder(
    db,
    { path: `/models/${name}`, recursive: true, extensions: ['.stl'], autoScan: false },
    new Date(),
  );
  if (rescanMinutes === null) {
    return added;
  }
  return updateFolder(db, added.id, { rescanMinutes })?.folder ?? added;
}

describe('RescanSchedule', () => {
  it('scans when a folder is due, then waits again', async () => {
    folder('nas', 15);
    const startScan = vi.fn().mockResolvedValue(undefined);
    const schedule = new RescanSchedule(db, startScan);
    schedule.sync();

    await vi.advanceTimersByTimeAsync(14 * MINUTE);
    expect(startScan).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1 * MINUTE);
    expect(startScan).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(15 * MINUTE);
    expect(startScan).toHaveBeenCalledTimes(2);
    schedule.close();
  });

  it('does nothing for folders without a schedule', async () => {
    folder('plain', null);
    const startScan = vi.fn().mockResolvedValue(undefined);
    const schedule = new RescanSchedule(db, startScan);
    schedule.sync();

    await vi.advanceTimersByTimeAsync(2 * 24 * 60 * MINUTE);

    expect(startScan).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('uses the shortest wait of all folders and scans only once', async () => {
    folder('hourly', 60);
    folder('quarter', 15);
    const startScan = vi.fn().mockResolvedValue(undefined);
    const schedule = new RescanSchedule(db, startScan);
    schedule.sync();

    await vi.advanceTimersByTimeAsync(15 * MINUTE);

    expect(startScan).toHaveBeenCalledTimes(1);
    schedule.close();
  });

  it('starts every wait again after any scan', async () => {
    const nas = folder('nas', 60);
    const startScan = vi.fn().mockResolvedValue(undefined);
    const schedule = new RescanSchedule(db, startScan);
    schedule.sync();

    await vi.advanceTimersByTimeAsync(50 * MINUTE);
    schedule.scanFinished(); // for example, someone pressed Scan now
    await vi.advanceTimersByTimeAsync(50 * MINUTE);
    expect(startScan).not.toHaveBeenCalled();
    expect(schedule.nextRescanAt(nas.id)).toBe('2026-12-12T11:50:00.000Z');

    await vi.advanceTimersByTimeAsync(10 * MINUTE);
    expect(startScan).toHaveBeenCalledTimes(1);
    schedule.close();
  });

  it('says when each folder is next due, and nothing for a folder without a schedule', () => {
    const nas = folder('nas', 360);
    const plain = folder('plain', null);
    const schedule = new RescanSchedule(db, vi.fn().mockResolvedValue(undefined));
    schedule.sync();

    expect(schedule.nextRescanAt(nas.id)).toBe('2026-12-12T16:00:00.000Z');
    expect(schedule.nextRescanAt(plain.id)).toBeNull();
    schedule.close();
  });

  it('follows a changed or removed schedule', async () => {
    const nas = folder('nas', 15);
    const startScan = vi.fn().mockResolvedValue(undefined);
    const schedule = new RescanSchedule(db, startScan);
    schedule.sync();
    await vi.advanceTimersByTimeAsync(10 * MINUTE);

    updateFolder(db, nas.id, { rescanMinutes: 60 });
    schedule.sync();
    expect(schedule.nextRescanAt(nas.id)).toBe('2026-12-12T11:10:00.000Z');
    await vi.advanceTimersByTimeAsync(59 * MINUTE);
    expect(startScan).not.toHaveBeenCalled();

    // Syncing again without a change keeps the wait.
    schedule.sync();
    expect(schedule.nextRescanAt(nas.id)).toBe('2026-12-12T11:10:00.000Z');

    updateFolder(db, nas.id, { rescanMinutes: null });
    schedule.sync();
    expect(schedule.nextRescanAt(nas.id)).toBeNull();
    await vi.advanceTimersByTimeAsync(24 * 60 * MINUTE);
    expect(startScan).not.toHaveBeenCalled();
  });

  it('waits for the next time even if a scan fails, and stops when closed', async () => {
    folder('nas', 15);
    const startScan = vi.fn().mockRejectedValue(new Error('disk gone'));
    const onError = vi.fn();
    const schedule = new RescanSchedule(db, startScan, Date.now, onError);
    schedule.sync();

    await vi.advanceTimersByTimeAsync(15 * MINUTE);
    expect(onError).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(1);
    await vi.advanceTimersByTimeAsync(15 * MINUTE);
    expect(startScan).toHaveBeenCalledTimes(2);

    schedule.close();
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe('the migration', () => {
  it('gives every folder from before no schedule', () => {
    const raw = new Database(':memory:');
    for (const [index, sql] of migrations.slice(0, 11).entries()) {
      raw.exec(sql);
      raw.pragma(`user_version = ${index + 1}`);
    }
    raw
      .prepare(
        "INSERT INTO folders (path, extensions, created_at, auto_scan) VALUES ('/m', '.stl', 'x', 1)",
      )
      .run();

    migrate(raw);

    expect(raw.prepare('SELECT rescan_minutes FROM folders').get()).toEqual({
      rescan_minutes: null,
    });
    expect(() => raw.prepare('UPDATE folders SET rescan_minutes = 0').run()).toThrow();
    raw.close();
  });
});

describe('the schedule in the server', () => {
  let app: FastifyInstance;
  let root: string;

  beforeEach(() => {
    vi.useRealTimers();
    root = mkdtempSync(path.join(tmpdir(), 'layerloft-rescan-'));
    writeFileSync(path.join(root, 'a.stl'), 'a');
    app = buildServer({ openForTests: true, db, watch: true });
  });

  afterEach(async () => {
    await app.close();
    rmSync(root, { recursive: true, force: true });
  });

  async function add(): Promise<Folder> {
    const response = await app.inject({
      method: 'POST',
      url: '/api/folders',
      payload: { path: root, autoScan: false },
    });
    return response.json<Folder>();
  }

  async function summaryOf(id: number) {
    const response = await app.inject({ method: 'GET', url: '/api/folders' });
    return response
      .json<{
        folders: { id: number; rescanMinutes: number | null; nextRescanAt: string | null }[];
      }>()
      .folders.find((candidate) => candidate.id === id);
  }

  it('has no schedule at first, and sets, shows, and clears one', async () => {
    const added = await add();
    expect(added.rescanMinutes).toBeNull();
    expect(await summaryOf(added.id)).toMatchObject({ rescanMinutes: null, nextRescanAt: null });

    const set = await app.inject({
      method: 'PATCH',
      url: `/api/folders/${added.id}`,
      payload: { rescanMinutes: 60 },
    });
    expect(set.statusCode).toBe(200);
    expect(set.json()).toMatchObject({ rescanMinutes: 60 });
    const next = (await summaryOf(added.id))?.nextRescanAt ?? '';
    expect(Date.parse(next) - Date.now()).toBeGreaterThan(59 * MINUTE);
    expect(Date.parse(next) - Date.now()).toBeLessThanOrEqual(60 * MINUTE);

    const cleared = await app.inject({
      method: 'PATCH',
      url: `/api/folders/${added.id}`,
      payload: { rescanMinutes: null },
    });
    expect(cleared.json()).toMatchObject({ rescanMinutes: null, nextRescanAt: null });
  });

  it('changes nothing in a dry run, and keeps the other options', async () => {
    const added = await add();

    const dry = await app.inject({
      method: 'PATCH',
      url: `/api/folders/${added.id}`,
      payload: { rescanMinutes: 15, dryRun: true },
    });

    expect(dry.json()).toMatchObject({ rescanMinutes: null, removedModels: 0 });
    expect(await summaryOf(added.id)).toMatchObject({ rescanMinutes: null });
    const kept = await app.inject({
      method: 'PATCH',
      url: `/api/folders/${added.id}`,
      payload: { rescanMinutes: 15 },
    });
    expect(kept.json()).toMatchObject({ recursive: true, autoScan: false, rescanMinutes: 15 });
  });

  it('only takes the offered choices', async () => {
    const added = await add();
    for (const rescanMinutes of [0, 7, -15, 1.5, 'daily']) {
      const response = await app.inject({
        method: 'PATCH',
        url: `/api/folders/${added.id}`,
        payload: { rescanMinutes },
      });
      expect(response.statusCode).toBe(400);
    }
    expect(await summaryOf(added.id)).toMatchObject({ rescanMinutes: null });
  });

  it('scans by itself when a folder is due', async () => {
    const added = await add();
    // Only the clock is faked, so the scan itself reads files for real.
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    await app.inject({
      method: 'PATCH',
      url: `/api/folders/${added.id}`,
      payload: { rescanMinutes: 15 },
    });
    const modelCount = async () =>
      (await app.inject({ method: 'GET', url: '/api/models' })).json<{ models: unknown[] }>().models
        .length;
    expect(await modelCount()).toBe(0);

    vi.advanceTimersByTime(15 * MINUTE);
    vi.useRealTimers();

    const deadline = Date.now() + 8000;
    while ((await modelCount()) === 0 && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    expect(await modelCount()).toBe(1);
  });

  it('forgets the schedule of a removed folder', async () => {
    const added = await add();
    await app.inject({
      method: 'PATCH',
      url: `/api/folders/${added.id}`,
      payload: { rescanMinutes: 15 },
    });

    const removed = await app.inject({ method: 'DELETE', url: `/api/folders/${added.id}` });

    expect(removed.statusCode).toBe(200);
    expect(await summaryOf(added.id)).toBeUndefined();
  });
});
