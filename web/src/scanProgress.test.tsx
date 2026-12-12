import type { Model, ScanProgressEvent, ScanSummary } from '@layerloft/shared';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { App } from './App';
import type { LibraryApi } from './api';
import { createDemoApi } from './demoApi';
import { describeScanProgress, lastPathPart } from './format';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const noChanges: ScanSummary = {
  added: 0,
  updated: 0,
  moved: 0,
  restored: 0,
  markedMissing: 0,
  unchanged: 1,
  errors: [],
};

const benchy = {
  id: 1,
  name: 'benchy.stl',
  path: '/models/benchy.stl',
  hash: 'h1',
  size: 4_200_000,
  mtimeMs: 1_700_000_000_000,
  missingSince: null,
  source: 'scan',
  status: 'present',
  firstSeenAt: '2026-12-01T10:00:00.000Z',
  lastSeenAt: '2026-12-01T10:00:00.000Z',
  tags: [],
  hasNotes: false,
  files: [{ id: 1, name: 'benchy.stl', path: '/models/benchy.stl' }],
} as unknown as Model;

describe('describeScanProgress', () => {
  it('says what each part of a scan is doing', () => {
    expect(describeScanProgress({ phase: 'finding', done: 1200, total: null, current: null })).toBe(
      'Looking for files: 1,200 found',
    );
    expect(describeScanProgress({ phase: 'zips', done: 2, total: 5, current: null })).toBe(
      'Reading zips: 2 of 5',
    );
    expect(describeScanProgress({ phase: 'hashing', done: 412, total: 1030, current: null })).toBe(
      'Hashing files: 412 of 1,030',
    );
    expect(describeScanProgress({ phase: 'saving', done: 0, total: null, current: null })).toBe(
      'Saving the changes…',
    );
  });
});

describe('lastPathPart', () => {
  it('gives the name at the end of a path of either kind', () => {
    expect(lastPathPart('/models/zips/big-puzzle.zip')).toBe('big-puzzle.zip');
    expect(lastPathPart('C:\\Models\\Boats')).toBe('Boats');
    expect(lastPathPart('/models/Boats/')).toBe('Boats');
    expect(lastPathPart('plain.stl')).toBe('plain.stl');
  });
});

function appWith(subscribeImpl: LibraryApi['subscribe']): void {
  const api = {
    listModels: vi.fn().mockResolvedValue([benchy]),
    getAuth: () =>
      Promise.resolve({ configured: false, signedIn: false, canChange: true, canSetUp: true }),
    listSamples: vi.fn().mockResolvedValue([]),
    scan: vi.fn().mockResolvedValue(noChanges),
    listFolders: vi.fn().mockResolvedValue([]),
    listNotes: vi.fn().mockResolvedValue({}),
    listTags: vi.fn().mockResolvedValue([]),
    getSettings: vi.fn().mockResolvedValue({ thumbnailMaxMb: 50 }),
    subscribe: subscribeImpl,
    thumbnailUrl: () => '/thumb.png',
    partThumbnailUrl: () => '/thumb.png',
    fileUrl: () => '/file',
  } as unknown as LibraryApi;
  render(<App api={api} />);
}

describe('the scan progress in the header', () => {
  it('shows a scan that started by itself, and stops when it is over', async () => {
    let send: (event: ScanProgressEvent) => void = () => undefined;
    appWith((_onChange, onScanProgress) => {
      send = onScanProgress ?? (() => undefined);
      return () => undefined;
    });
    await screen.findByText('benchy.stl');

    act(() =>
      send({
        scanning: true,
        progress: {
          phase: 'hashing',
          done: 412,
          total: 1030,
          current: '/models/zips/big-puzzle.zip',
        },
      }),
    );

    expect(screen.getByText('Hashing files: 412 of 1,030')).toBeTruthy();
    expect(screen.getByText('big-puzzle.zip').getAttribute('title')).toBe(
      '/models/zips/big-puzzle.zip',
    );
    const bar = screen.getByRole('progressbar', { name: 'Scan progress' });
    expect(bar.getAttribute('value')).toBe('412');
    expect(bar.getAttribute('max')).toBe('1030');
    // A scan is already running, so the button waits.
    const button = screen.getByRole('button', { name: 'Scanning…' });
    expect((button as HTMLButtonElement).disabled).toBe(true);

    act(() => send({ scanning: false, progress: null }));

    expect(screen.queryByText(/Hashing files/)).toBeNull();
    expect((screen.getByRole('button', { name: 'Scan now' }) as HTMLButtonElement).disabled).toBe(
      false,
    );
  });

  it('shows a bar without a position when the total is not known yet', async () => {
    let send: (event: ScanProgressEvent) => void = () => undefined;
    appWith((_onChange, onScanProgress) => {
      send = onScanProgress ?? (() => undefined);
      return () => undefined;
    });
    await screen.findByText('benchy.stl');

    act(() =>
      send({
        scanning: true,
        progress: { phase: 'finding', done: 7, total: null, current: '/models/Boats' },
      }),
    );

    expect(screen.getByText('Looking for files: 7 found')).toBeTruthy();
    expect(screen.getByRole('progressbar').getAttribute('value')).toBeNull();
    expect(screen.getByText('Boats')).toBeTruthy();
  });

  it('keeps the result of the last scan after the progress is gone', async () => {
    let send: (event: ScanProgressEvent) => void = () => undefined;
    appWith((_onChange, onScanProgress) => {
      send = onScanProgress ?? (() => undefined);
      return () => undefined;
    });
    await screen.findByText('benchy.stl');

    fireEvent.click(screen.getByRole('button', { name: 'Scan now' }));

    expect(await screen.findByText('Scan finished: No changes')).toBeTruthy();
    act(() => send({ scanning: false, progress: null }));
    expect(screen.getByText('Scan finished: No changes')).toBeTruthy();
  });
});

describe('the demo scan', () => {
  it('takes a moment and reports progress like a server, then says it is over', async () => {
    const sample = { ...benchy, id: -1, source: 'sample' };
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({ ok: true, json: () => Promise.resolve({ samples: [sample] }) }),
    );
    const api = createDemoApi('./data.json', 1);
    const events: ScanProgressEvent[] = [];
    const stop = api.subscribe(
      () => undefined,
      (event) => events.push(event),
    );

    await api.scan();

    expect(events[0]?.progress?.phase).toBe('finding');
    expect(events.some((event) => event.progress?.phase === 'hashing')).toBe(true);
    expect(events.at(-1)).toEqual({ scanning: false, progress: null });
    stop();
    events.length = 0;
    await api.scan();
    expect(events).toEqual([]);
  });

  it('does not wait at all when there is no pause', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({ ok: true, json: () => Promise.resolve({ samples: [] }) }),
    );
    const api = createDemoApi('./data.json', 0);
    const events: ScanProgressEvent[] = [];
    api.subscribe(
      () => undefined,
      (event) => events.push(event),
    );

    await api.scan();

    expect(events).toEqual([]);
  });
});
