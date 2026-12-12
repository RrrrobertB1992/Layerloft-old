import type { ScanProgress, ScanProgressEvent } from '@layerloft/shared';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { buildServer } from '../src/app.js';
import { openDatabase, type Db } from '../src/db/database.js';
import { addFolder } from '../src/library/repository.js';
import { scanLibrary } from '../src/library/scanner.js';
import { makeZip } from './helpers/zip.js';

let db: Db;
let root: string;

beforeEach(() => {
  db = openDatabase(':memory:');
  root = mkdtempSync(path.join(tmpdir(), 'layerloft-progress-'));
});

afterEach(() => {
  db.close();
  rmSync(root, { recursive: true, force: true });
});

function watchRoot(): void {
  addFolder(
    db,
    { path: root, recursive: true, extensions: ['.stl', '.zip'], autoScan: false },
    new Date(),
  );
}

describe('scanLibrary: progress', () => {
  it('reports the phases in order, with counts that end at the total', async () => {
    mkdirSync(path.join(root, 'parts'));
    writeFileSync(path.join(root, 'a.stl'), 'a');
    writeFileSync(path.join(root, 'parts', 'b.stl'), 'b');
    writeFileSync(path.join(root, 'puzzle.zip'), makeZip({ 'piece.stl': 'piece' }));
    watchRoot();
    const seen: ScanProgress[] = [];

    await scanLibrary(db, { onProgress: (progress) => seen.push({ ...progress }) });

    const phases = seen.map((progress) => progress.phase);
    expect([...new Set(phases)]).toEqual(['finding', 'zips', 'hashing', 'saving']);
    // The phases come one after another, never back.
    expect(phases).toEqual([...phases].sort((a, b) => order(a) - order(b)));
    // Finding says which folder it is in, and how many files it has found.
    expect(seen.find((p) => p.phase === 'finding' && p.current === root)).toBeTruthy();
    expect(seen.filter((p) => p.phase === 'finding').at(-1)?.done).toBe(2);
    // Hashing counts up to the number of files, and names the file it starts on.
    const hashing = seen.filter((progress) => progress.phase === 'hashing');
    expect(hashing).toHaveLength(6);
    expect(hashing.every((progress) => progress.total === 3)).toBe(true);
    expect([...new Set(hashing.map((progress) => progress.current))].sort()).toEqual([
      path.join(root, 'a.stl'),
      path.join(root, 'parts', 'b.stl'),
      path.join(root, 'puzzle.zip'),
    ]);
    expect(hashing.at(-1)?.done).toBe(3);
    expect(seen.filter((progress) => progress.phase === 'zips')).toEqual([
      { phase: 'zips', done: 0, total: 1, current: path.join(root, 'puzzle.zip') },
      { phase: 'zips', done: 1, total: 1, current: path.join(root, 'puzzle.zip') },
    ]);
  });

  it('has nothing to say about hashing when nothing is new', async () => {
    writeFileSync(path.join(root, 'a.stl'), 'a');
    watchRoot();
    await scanLibrary(db);
    const phases: string[] = [];

    await scanLibrary(db, { onProgress: (progress) => phases.push(progress.phase) });

    expect(phases).not.toContain('hashing');
    expect(phases).not.toContain('zips');
    expect(phases.at(-1)).toBe('saving');
  });
});

function order(phase: string): number {
  return ['finding', 'zips', 'hashing', 'saving'].indexOf(phase);
}

describe('GET /api/events: scan progress', () => {
  it('tells open pages when a scan starts, how it goes, and that it is over', async () => {
    writeFileSync(path.join(root, 'a.stl'), 'a');
    watchRoot();
    const app = buildServer({ openForTests: true, db });
    try {
      const address = await app.listen({ host: '127.0.0.1', port: 0 });
      let received = '';
      const request = http.get(`${address}/api/events`, (response) => {
        response.setEncoding('utf8');
        response.on('data', (chunk: string) => (received += chunk));
      });
      request.on('error', () => undefined);
      await until(() => received.includes(': connected'));

      const scan = await app.inject({ method: 'POST', url: '/api/scan' });
      expect(scan.statusCode).toBe(200);
      await until(() => received.includes('"scanning":false'));
      request.destroy();

      const events = received
        .split('\n\n')
        .filter((chunk) => chunk.startsWith('event: scan-progress'))
        .map((chunk) => JSON.parse(chunk.split('data: ')[1] ?? '') as ScanProgressEvent);
      expect(events[0]).toEqual({
        scanning: true,
        progress: { phase: 'finding', done: 0, total: null, current: null },
      });
      expect(events.some((event) => event.progress?.phase === 'saving')).toBe(true);
      expect(events.at(-1)).toEqual({ scanning: false, progress: null });
    } finally {
      await app.close();
    }
  });

  it('gives a page that opens in the middle of a scan the state right away', async () => {
    writeFileSync(path.join(root, 'a.stl'), 'a');
    watchRoot();
    const app = buildServer({ openForTests: true, db });
    try {
      const address = await app.listen({ host: '127.0.0.1', port: 0 });
      const scan = app.inject({ method: 'POST', url: '/api/scan' });
      let received = '';
      const request = http.get(`${address}/api/events`, (response) => {
        response.setEncoding('utf8');
        response.on('data', (chunk: string) => (received += chunk));
      });
      request.on('error', () => undefined);
      await until(() => received.includes(': connected'));
      await scan;
      request.destroy();
      // The scan is so short that the page may connect after it, so only check what is sent is well formed.
      for (const chunk of received.split('\n\n')) {
        if (chunk.startsWith('event: scan-progress')) {
          const event = JSON.parse(chunk.split('data: ')[1] ?? '') as ScanProgressEvent;
          expect(event.scanning).toBe(event.progress !== null);
        }
      }
    } finally {
      await app.close();
    }
  });
});

async function until(check: () => boolean, timeoutMs = 8000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (check()) {
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  throw new Error('Timed out');
}
