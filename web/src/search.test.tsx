import type { Model } from '@layerloft/shared';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from './App';
import type { LibraryApi } from './api';
import { createDemoApi } from './demoApi';
import { describeReasons, matchesSearch, searchWords, zipReasons } from './search';

function model(id: number, name: string, extra: Partial<Model> = {}): Model {
  return {
    id,
    path: `/models/${name}`,
    name,
    size: 1000,
    mtimeMs: 1,
    hash: `hash-${id}`,
    status: 'present',
    source: 'scan',
    firstSeenAt: '2026-12-01T10:00:00.000Z',
    lastSeenAt: '2026-12-08T10:00:00.000Z',
    missingSince: null,
    files: [
      {
        id,
        path: `/models/${name}`,
        name,
        size: 1000,
        mtimeMs: 1,
        hash: `hash-${id}`,
        status: 'present',
        missingSince: null,
        parts: [],
      },
    ],
    tags: [],
    hasNotes: false,
    ...extra,
  };
}

const cone = model(1, 'cone.stl', { tags: [{ id: 1, name: 'Traffic' }], hasNotes: true });
const cube = model(2, 'cube.stl');
const lidFiles = model(3, 'box.zip');
lidFiles.files[0]!.parts = [{ id: 30, name: 'parts/lid.stl', size: 5, thumbnail: '' }];
const all = [cone, cube, lidFiles];

describe('matchesSearch', () => {
  it('splits words and ignores case and extra spaces', () => {
    expect(searchWords('  Red   CONE ')).toEqual(['red', 'cone']);
    expect(searchWords('   ')).toEqual([]);
  });

  it('matches name, file names, zip contents, tags, and the note', () => {
    expect(matchesSearch(cone, ['cone'], undefined)).toBe(true);
    expect(matchesSearch(cone, ['traffic'], undefined)).toBe(true);
    expect(matchesSearch(cone, ['0.12'], '0.12 mm layers')).toBe(true);
    expect(matchesSearch(lidFiles, ['lid'], undefined)).toBe(true);
    expect(matchesSearch(cube, ['traffic'], undefined)).toBe(false);
  });

  it('needs every word, in any place and order', () => {
    expect(matchesSearch(cone, ['traffic', 'slowly', 'cone'], 'print slowly')).toBe(true);
    expect(matchesSearch(cone, ['traffic', 'zzz'], 'print slowly')).toBe(false);
  });

  it('matches everything when there are no words', () => {
    expect(matchesSearch(cube, [], undefined)).toBe(true);
  });
});

function fakeApi(overrides: Partial<LibraryApi> = {}): LibraryApi {
  return {
    listModels: vi.fn().mockResolvedValue(all),
    getAuth: () =>
      Promise.resolve({ configured: false, signedIn: false, canChange: true, canSetUp: true }),
    setUpPassword: vi.fn(),
    signIn: vi.fn(),
    signOut: vi.fn(),
    listSamples: vi.fn().mockResolvedValue([]),
    scan: vi.fn(),
    listFolders: vi.fn().mockResolvedValue([]),
    addFolder: vi.fn(),
    removeFolder: vi.fn(),
    browse: vi.fn(),
    setFolderAutoScan: vi.fn(),
    updateFolder: vi.fn(),
    listNotes: vi.fn().mockResolvedValue([{ id: 2, notes: 'print slowly in white' }]),
    getNotes: vi.fn().mockResolvedValue(''),
    setNotes: vi.fn(),
    listTags: vi.fn().mockResolvedValue([{ id: 1, name: 'Traffic', modelCount: 1 }]),
    createTag: vi.fn(),
    renameTag: vi.fn(),
    deleteTag: vi.fn(),
    addModelTag: vi.fn(),
    removeModelTag: vi.fn(),
    subscribe: vi.fn().mockReturnValue(() => undefined),
    fileUrl: (file) => `/files/${file.id}`,
    partUrl: (_file, part) => `/parts/${part.id}`,
    thumbnailUrl: (m) => `/thumbs/${m.hash}`,
    partThumbnailUrl: (part) => `/thumbs/${part.thumbnail}`,
    getFileInfo: () => Promise.resolve({ info: null, pictures: [] }),
    pictureUrl: (file, picture) => `/pictures/${file.id}/${picture.index}`,
    getPartInfo: async () => ({ info: null, pictures: [] }),
    getGcodeInfo: async () => ({ info: null }),
    getSettings: async () => ({ thumbnailMaxMb: 50 }),
    saveSettings: async (settings) => ({ settings }),
    partPictureUrl: (part, picture) => `/part-pictures/${part.id}/${picture.index}`,
    ...overrides,
  };
}

function goTo(hash: string) {
  act(() => {
    window.location.hash = hash;
    window.dispatchEvent(new HashChangeEvent('hashchange'));
  });
}

beforeEach(() => {
  localStorage.clear();
  window.location.hash = '';
});
afterEach(() => cleanup());

const box = () => screen.getByRole('searchbox', { name: 'Search models' });
const type = (text: string) => fireEvent.change(box(), { target: { value: text } });
const shown = () =>
  ['cone.stl', 'cube.stl', 'box.zip'].filter((name) => screen.queryByText(name) !== null);

describe('search in the library', () => {
  async function open(api = fakeApi()) {
    render(<App api={api} />);
    await screen.findByText('cone.stl');
    return api;
  }

  it('shows every model, and no count, until you type', async () => {
    const api = await open();
    expect(shown()).toEqual(['cone.stl', 'cube.stl', 'box.zip']);
    expect(screen.queryByText(/ of 3 models/)).toBeNull();
    expect(api.listNotes).not.toHaveBeenCalled();
  });

  it('filters as you type by name, tag, zip contents, and note', async () => {
    await open();
    type('cone');
    expect(shown()).toEqual(['cone.stl']);
    expect(screen.getByText('1 of 3 models')).toBeTruthy();

    type('traffic');
    expect(shown()).toEqual(['cone.stl']);

    type('LID');
    expect(shown()).toEqual(['box.zip']);

    type('slowly white');
    await waitFor(() => expect(shown()).toEqual(['cube.stl']));
  });

  it('works together with the tag filter', async () => {
    await open();
    fireEvent.click(screen.getByRole('button', { name: /Traffic/ }));
    expect(shown()).toEqual(['cone.stl']);
    type('cube');
    expect(shown()).toEqual([]);
    expect(screen.getByText('No models match')).toBeTruthy();
  });

  it('says nothing matches, and Clear search brings everything back', async () => {
    await open();
    type('zzz');
    expect(screen.getByText('No models match')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Clear search' }));
    expect(shown()).toEqual(['cone.stl', 'cube.stl', 'box.zip']);
    expect((box() as HTMLInputElement).value).toBe('');
  });

  it('keeps the search in the address and restores it when you come back', async () => {
    await open();
    type('cone');
    expect(window.location.hash).toBe('#/?q=cone');
    goTo('#/model/1');
    await screen.findByRole('heading', { name: /cone\.stl/ });
    goTo('#/?q=cone');
    expect((box() as HTMLInputElement).value).toBe('cone');
    expect(shown()).toEqual(['cone.stl']);
  });

  it('opens straight to a search from the address', async () => {
    window.location.hash = '#/?q=cube';
    render(<App api={fakeApi()} />);
    await screen.findByText('cube.stl');
    expect(shown()).toEqual(['cube.stl']);
  });

  it('does not add a history step for each letter', async () => {
    await open();
    const before = window.history.length;
    type('c');
    type('co');
    type('con');
    expect(window.history.length).toBe(before);
  });

  it('loads the notes only once you search, and again when the library changes', async () => {
    const api = await open();
    type('slowly');
    await waitFor(() => expect(api.listNotes).toHaveBeenCalledTimes(1));
    expect(shown()).toEqual(['cube.stl']);
  });

  it('still searches names and tags when the notes cannot be loaded', async () => {
    await open(fakeApi({ listNotes: vi.fn().mockRejectedValue(new Error('down')) }));
    type('cone');
    expect(shown()).toEqual(['cone.stl']);
  });

  it('keeps words with special characters out of trouble', async () => {
    await open();
    type('a&b=c #d%');
    expect(screen.getByText('No models match')).toBeTruthy();
    expect((box() as HTMLInputElement).value).toBe('a&b=c #d%');
  });
});

describe('search in the demo', () => {
  it('searches the samples by name, with no notes to load', async () => {
    const sample = model(-1, 'sample-cone.stl', { source: 'sample' });
    const other = model(-2, 'sample-cube.stl', { source: 'sample' });
    const api = createDemoApi();
    api.listModels = vi.fn().mockResolvedValue([]);
    api.listSamples = vi.fn().mockResolvedValue([sample, other]);
    render(<App api={api} />);
    await screen.findByText('sample-cone.stl');
    type('cube');
    expect(screen.queryByText('sample-cone.stl')).toBeNull();
    expect(screen.getByText('sample-cube.stl')).toBeTruthy();
  });
});

describe('files inside zips', () => {
  it('are searched unless the mode is names only', () => {
    expect(matchesSearch(lidFiles, ['lid'], undefined, 'reason')).toBe(true);
    expect(matchesSearch(lidFiles, ['lid'], undefined, 'zips')).toBe(true);
    expect(matchesSearch(lidFiles, ['lid'], undefined, 'names')).toBe(false);
    expect(matchesSearch(lidFiles, ['box'], undefined, 'names')).toBe(true);
  });

  it('give a reason only when the model matched through them', () => {
    expect(zipReasons(lidFiles, ['lid'], undefined)).toEqual(['lid.stl']);
    expect(zipReasons(lidFiles, ['box'], undefined)).toEqual([]);
    // Matched by the name for one word and the zip for the other: the zip is still the reason.
    expect(zipReasons(lidFiles, ['box', 'lid'], undefined)).toEqual(['lid.stl']);
    expect(zipReasons(cone, ['cone'], undefined)).toEqual([]);
    // The name already matches, so the zip is not the reason.
    const named = model(4, 'lid-box.zip');
    named.files[0]!.parts = [{ id: 40, name: 'parts/lid.stl', size: 5, thumbnail: '' }];
    expect(zipReasons(named, ['lid'], undefined)).toEqual([]);
  });

  it('are listed with at most two names', () => {
    expect(describeReasons(['a.stl'])).toBe('a.stl');
    expect(describeReasons(['a.stl', 'b.stl'])).toBe('a.stl, b.stl');
    expect(describeReasons(['a.stl', 'b.stl', 'c.stl', 'd.stl'])).toBe('a.stl, b.stl +2 more');
  });
});

describe('the way of searching', () => {
  async function open() {
    render(<App api={fakeApi()} />);
    await screen.findByText('cone.stl');
  }

  it('shows which file in a zip matched, by default', async () => {
    await open();
    type('lid');
    expect(screen.getByText('Matches: lid.stl')).toBeTruthy();
    type('box');
    expect(screen.queryByText(/Matches:/)).toBeNull();
    type('cone');
    expect(screen.queryByText(/Matches:/)).toBeNull();
  });

  it('shows it in the list view too', async () => {
    localStorage.setItem('layerloft.view', 'list');
    await open();
    type('lid');
    expect(screen.getByText('Matches: lid.stl')).toBeTruthy();
  });

  it('shows no explanation when you choose to search zips without one', async () => {
    localStorage.setItem('layerloft.searchMode', 'zips');
    await open();
    type('lid');
    expect(shown()).toEqual(['box.zip']);
    expect(screen.queryByText(/Matches:/)).toBeNull();
  });

  it('skips files inside zips when you choose model names only', async () => {
    localStorage.setItem('layerloft.searchMode', 'names');
    await open();
    type('lid');
    expect(shown()).toEqual([]);
    type('box');
    expect(shown()).toEqual(['box.zip']);
  });

  it('ignores a saved choice it does not know', async () => {
    localStorage.setItem('layerloft.searchMode', 'bogus');
    await open();
    type('lid');
    expect(screen.getByText('Matches: lid.stl')).toBeTruthy();
  });

  it('is chosen in Settings, saved, and applies when you go back to the library', async () => {
    await open();
    goTo('#/settings');
    const group = await screen.findByRole('radiogroup', { name: 'How to search' });
    const radios = within(group).getAllByRole('radio') as HTMLInputElement[];
    expect(radios.map((radio) => radio.checked)).toEqual([true, false, false]);

    fireEvent.click(within(group).getByLabelText(/Model names only/));
    expect(localStorage.getItem('layerloft.searchMode')).toBe('names');
    expect((within(group).getByLabelText(/Model names only/) as HTMLInputElement).checked).toBe(
      true,
    );

    goTo('#/?q=lid');
    await waitFor(() => expect(shown()).toEqual([]));
  });

  it('is in the demo settings too', async () => {
    const api = createDemoApi();
    api.listModels = vi.fn().mockResolvedValue([]);
    api.listSamples = vi.fn().mockResolvedValue([model(-1, 's.stl', { source: 'sample' })]);
    render(<App api={api} />);
    await screen.findByText('s.stl');
    goTo('#/settings');
    fireEvent.click(await screen.findByLabelText(/Search inside zips, no explanation/));
    expect(localStorage.getItem('layerloft.searchMode')).toBe('zips');
  });
});
