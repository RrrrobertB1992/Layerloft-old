import type { Model } from '@layerloft/shared';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from './App';
import type { LibraryApi } from './api';
import { DEFAULT_SORT, loadSort, saveSort, sortModels } from './sort';

function model(id: number, name: string, size: number, firstSeenAt: string): Model {
  return {
    id,
    path: `/models/${name}`,
    name,
    size,
    mtimeMs: 1,
    hash: `h${id}`,
    status: 'present',
    source: 'scan',
    firstSeenAt,
    lastSeenAt: firstSeenAt,
    missingSince: null,
    files: [],
    tags: [],
    hasNotes: false,
  };
}

const apple = model(1, 'apple.stl', 300, '2026-12-03T10:00:00.000Z');
const Banana = model(2, 'Banana.stl', 100, '2026-12-01T10:00:00.000Z');
const cherry = model(3, 'cherry.stl', 200, '2026-12-02T10:00:00.000Z');
const part10 = model(4, 'part10.stl', 200, '2026-12-02T10:00:00.000Z');
const part2 = model(5, 'part2.stl', 200, '2026-12-02T10:00:00.000Z');

const names = (list: Model[]) => list.map((m) => m.name);

beforeEach(() => {
  localStorage.clear();
  window.location.hash = '';
});
afterEach(() => cleanup());

describe('sortModels', () => {
  const all = [cherry, apple, Banana];

  it('sorts by name, ignoring case', () => {
    expect(names(sortModels(all, { key: 'name', direction: 'asc' }))).toEqual([
      'apple.stl',
      'Banana.stl',
      'cherry.stl',
    ]);
    expect(names(sortModels(all, { key: 'name', direction: 'desc' }))[0]).toBe('cherry.stl');
  });

  it('puts numbers in number order', () => {
    expect(names(sortModels([part10, part2], DEFAULT_SORT))).toEqual(['part2.stl', 'part10.stl']);
  });

  it('sorts by date added and by size, both ways', () => {
    expect(names(sortModels(all, { key: 'dateAdded', direction: 'asc' }))).toEqual([
      'Banana.stl',
      'cherry.stl',
      'apple.stl',
    ]);
    expect(names(sortModels(all, { key: 'size', direction: 'desc' }))).toEqual([
      'apple.stl',
      'cherry.stl',
      'Banana.stl',
    ]);
  });

  it('breaks ties by name, whichever way the sort goes, and does not change the input', () => {
    const tied = [part2, cherry];
    expect(names(sortModels(tied, { key: 'size', direction: 'desc' }))).toEqual([
      'cherry.stl',
      'part2.stl',
    ]);
    expect(names(sortModels(tied, { key: 'size', direction: 'asc' }))).toEqual([
      'cherry.stl',
      'part2.stl',
    ]);
    expect(names(tied)).toEqual(['part2.stl', 'cherry.stl']);
  });
});

describe('remembering the sort', () => {
  it('starts with name, A to Z', () => {
    expect(loadSort()).toEqual({ key: 'name', direction: 'asc' });
  });

  it('keeps a saved choice, and ignores a broken one', () => {
    saveSort({ key: 'size', direction: 'desc' });
    expect(loadSort()).toEqual({ key: 'size', direction: 'desc' });
    localStorage.setItem('layerloft.sort', '{"key":"color","direction":"asc"}');
    expect(loadSort()).toEqual(DEFAULT_SORT);
    localStorage.setItem('layerloft.sort', 'not json');
    expect(loadSort()).toEqual(DEFAULT_SORT);
  });
});

describe('the sort control in the library', () => {
  function fakeApi(): LibraryApi {
    return {
      listModels: vi.fn().mockResolvedValue([cherry, apple, Banana]),
      getAuth: () =>
        Promise.resolve({ configured: false, signedIn: false, canChange: true, canSetUp: true }),
      listSamples: vi.fn().mockResolvedValue([]),
      listTags: vi.fn().mockResolvedValue([]),
      listNotes: vi.fn().mockResolvedValue([]),
      subscribe: vi.fn().mockReturnValue(() => undefined),
      thumbnailUrl: (m: Model) => `/thumbs/${m.hash}`,
    } as unknown as LibraryApi;
  }

  function order(): string[] {
    return [...document.querySelectorAll('.card-link')].map((link) => link.textContent ?? '');
  }

  it('sorts the library, flips the direction, and remembers the choice', async () => {
    render(<App api={fakeApi()} />);
    await screen.findByText('apple.stl');
    expect(order()).toEqual(['apple.stl', 'Banana.stl', 'cherry.stl']);

    fireEvent.change(screen.getByLabelText('Sort by'), { target: { value: 'size' } });
    // Biggest first is picked for size.
    expect(order()).toEqual(['apple.stl', 'cherry.stl', 'Banana.stl']);

    fireEvent.click(screen.getByRole('button', { name: /Descending/ }));
    expect(order()).toEqual(['Banana.stl', 'cherry.stl', 'apple.stl']);
    expect(loadSort()).toEqual({ key: 'size', direction: 'asc' });

    cleanup();
    render(<App api={fakeApi()} />);
    await screen.findByText('apple.stl');
    expect((screen.getByLabelText('Sort by') as HTMLSelectElement).value).toBe('size');
    expect(order()).toEqual(['Banana.stl', 'cherry.stl', 'apple.stl']);
  });

  it('sorts the list view too', async () => {
    localStorage.setItem('layerloft.view', 'list');
    localStorage.setItem('layerloft.sort', '{"key":"dateAdded","direction":"desc"}');
    render(<App api={fakeApi()} />);
    await screen.findByText('apple.stl');
    const rows = screen.getAllByRole('row').slice(1);
    expect(rows.map((row) => within(row).getByRole('link').textContent)).toEqual([
      'apple.stl',
      'cherry.stl',
      'Banana.stl',
    ]);
  });
});
