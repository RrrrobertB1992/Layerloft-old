import type { Folder, FolderSummary, ModelsResponse } from '@layerloft/shared';
import type { FastifyInstance } from 'fastify';
import { mkdirSync, mkdtempSync, renameSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { buildServer, type ServerOptions } from '../src/app.js';
import { openDatabase, type Db } from '../src/db/database.js';
import { addFolder } from '../src/library/repository.js';

let app: FastifyInstance;
let db: Db;
let root: string;

function start(options: Partial<ServerOptions> = {}): void {
  app = buildServer({ openForTests: true, db, watch: true, autoScanDelayMs: 50, ...options });
}

beforeEach(() => {
  db = openDatabase(':memory:');
  root = mkdtempSync(path.join(tmpdir(), 'layerloft-autoscan-'));
  start();
});

afterEach(async () => {
  await app.close();
  rmSync(root, { recursive: true, force: true });
});

async function waitFor(check: () => Promise<boolean>, timeoutMs = 8000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await check()) {
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error('Timed out waiting for the library to update');
}

async function modelsNow(): Promise<{ name: string; status: string }[]> {
  const response = await app.inject({ method: 'GET', url: '/api/models' });
  return response.json<ModelsResponse>().models.map(({ name, status }) => ({ name, status }));
}

async function foldersNow(): Promise<FolderSummary[]> {
  const response = await app.inject({ method: 'GET', url: '/api/folders' });
  return response.json<{ folders: FolderSummary[] }>().folders;
}

async function addWatched(payload: object): Promise<Folder> {
  const response = await app.inject({
    method: 'POST',
    url: '/api/folders',
    payload: { path: root, ...payload },
  });
  return response.json<Folder>();
}

function quiet(ms = 600): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

describe('automatic scanning', () => {
  it('scans a folder when it is added, then follows added, renamed, and deleted files', async () => {
    writeFileSync(path.join(root, 'a.stl'), 'a');
    await addWatched({});

    await waitFor(async () => (await modelsNow()).length === 1);
    expect((await foldersNow())[0]).toMatchObject({ autoScan: true, watching: true });

    writeFileSync(path.join(root, 'b.stl'), 'b');
    await waitFor(async () => (await modelsNow()).length === 2);

    renameSync(path.join(root, 'a.stl'), path.join(root, 'renamed.stl'));
    await waitFor(async () => (await modelsNow()).some((m) => m.name === 'renamed.stl'));
    expect(await modelsNow()).toHaveLength(2);

    unlinkSync(path.join(root, 'b.stl'));
    await waitFor(async () =>
      (await modelsNow()).some((m) => m.name === 'b.stl' && m.status === 'missing'),
    );
  });

  it('follows changes in subfolders of a recursive folder', async () => {
    await addWatched({});
    mkdirSync(path.join(root, 'sub'));
    writeFileSync(path.join(root, 'sub', 'deep.stl'), 'deep');

    await waitFor(async () => (await modelsNow()).some((m) => m.name === 'deep.stl'));
  });

  it('does not follow changes while auto-scan is off, until a scan is started', async () => {
    writeFileSync(path.join(root, 'a.stl'), 'a');
    await addWatched({ autoScan: false });
    await app.inject({ method: 'POST', url: '/api/scan' });
    expect(await modelsNow()).toHaveLength(1);
    expect((await foldersNow())[0]).toMatchObject({ autoScan: false, watching: false });

    writeFileSync(path.join(root, 'b.stl'), 'b');
    await quiet();
    expect(await modelsNow()).toHaveLength(1);

    await app.inject({ method: 'POST', url: '/api/scan' });
    expect(await modelsNow()).toHaveLength(2);
  });

  it('catches up on changes made while it was off when it is turned back on', async () => {
    const folder = await addWatched({ autoScan: false });
    writeFileSync(path.join(root, 'a.stl'), 'a');
    await quiet(200);
    expect(await modelsNow()).toEqual([]);

    const response = await app.inject({
      method: 'PATCH',
      url: `/api/folders/${folder.id}`,
      payload: { autoScan: true },
    });

    expect(response.json<FolderSummary>()).toMatchObject({ autoScan: true, watching: true });
    await waitFor(async () => (await modelsNow()).length === 1);
  });

  it('stops following a folder when auto-scan is turned off', async () => {
    writeFileSync(path.join(root, 'seed.stl'), 'seed');
    const folder = await addWatched({});
    await waitFor(async () => (await modelsNow()).length === 1);

    const response = await app.inject({
      method: 'PATCH',
      url: `/api/folders/${folder.id}`,
      payload: { autoScan: false },
    });
    expect(response.json<FolderSummary>()).toMatchObject({ autoScan: false, watching: false });

    writeFileSync(path.join(root, 'late.stl'), 'late');
    await quiet();
    expect(await modelsNow()).toEqual([{ name: 'seed.stl', status: 'present' }]);
  });

  it('stops following a folder when it is removed', async () => {
    writeFileSync(path.join(root, 'seed.stl'), 'seed');
    const folder = await addWatched({});
    await waitFor(async () => (await modelsNow()).length === 1);

    await app.inject({ method: 'DELETE', url: `/api/folders/${folder.id}` });
    writeFileSync(path.join(root, 'late.stl'), 'late');
    await quiet();

    expect(await modelsNow()).toEqual([]);
  });

  it('scans at startup for folders that have auto-scan on', async () => {
    await app.close();
    writeFileSync(path.join(root, 'a.stl'), 'a');
    db = openDatabase(':memory:');
    addFolder(
      db,
      { path: root, recursive: true, extensions: ['.stl'], autoScan: true },
      new Date(),
    );
    start();

    await app.ready();

    await waitFor(async () => (await modelsNow()).length === 1);
    expect((await foldersNow())[0]).toMatchObject({ watching: true });
  });

  it('says so when a folder cannot be watched', async () => {
    await app.close();
    const gone = path.join(root, 'gone');
    mkdirSync(gone);
    db = openDatabase(':memory:');
    addFolder(
      db,
      { path: gone, recursive: true, extensions: ['.stl'], autoScan: true },
      new Date(),
    );
    rmSync(gone, { recursive: true });
    start();

    await app.ready();

    expect((await foldersNow())[0]).toMatchObject({
      autoScan: true,
      watching: false,
      watchError: 'The folder could not be found.',
    });
  });

  it('ignores changes inside the folder it is told to ignore', async () => {
    await app.close();
    const data = path.join(root, 'data');
    mkdirSync(data);
    writeFileSync(path.join(root, 'seed.stl'), 'seed');
    db = openDatabase(':memory:');
    start({ ignoreChangesIn: data });
    await addWatched({});
    await waitFor(async () => (await modelsNow()).length === 1);

    writeFileSync(path.join(data, 'inside.stl'), 'inside');
    await quiet();

    expect(await modelsNow()).toEqual([{ name: 'seed.stl', status: 'present' }]);
  });

  it('starts no watchers unless asked to', async () => {
    await app.close();
    db = openDatabase(':memory:');
    start({ watch: false });

    await addWatched({});
    writeFileSync(path.join(root, 'a.stl'), 'a');
    await quiet();

    expect(await modelsNow()).toEqual([]);
    expect((await foldersNow())[0]).toMatchObject({ autoScan: true, watching: false });
  });
});

describe('GET /api/events', () => {
  it('tells open pages when the library changes', async () => {
    const address = await app.listen({ host: '127.0.0.1', port: 0 });
    const received: string[] = [];
    const request = http.get(`${address}/api/events`, (response) => {
      expect(response.headers['content-type']).toBe('text/event-stream');
      response.setEncoding('utf8');
      response.on('data', (chunk: string) => received.push(chunk));
    });
    request.on('error', () => undefined);
    await waitFor(async () => received.join('').includes(': connected'));

    await addWatched({ autoScan: false });

    await waitFor(async () => received.join('').includes('event: library-changed'));
    request.destroy();
  });

  it('does not keep the server from closing while a page is connected', async () => {
    const address = await app.listen({ host: '127.0.0.1', port: 0 });
    const request = http.get(`${address}/api/events`, (response) => {
      response.resume();
    });
    request.on('error', () => undefined);
    await waitFor(async () => (await foldersNow()).length === 0);

    await app.close();

    request.destroy();
    start();
  });
});
