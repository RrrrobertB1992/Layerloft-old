import type { BrowseResponse, Folder, FolderSummary, Model, ScanSummary } from '@layerloft/shared';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from './App';
import { DemoBanner } from './components/DemoNotes';
import type { LibraryApi } from './api';

function model(overrides: Partial<Model> & Pick<Model, 'id' | 'name'>): Model {
  const base = {
    path: `/models/boats/${overrides.name}`,
    size: 4_200_000,
    mtimeMs: 1_700_000_000_000,
    hash: `hash-${overrides.id}`,
    status: 'present' as const,
    source: 'scan' as const,
    firstSeenAt: '2026-12-01T10:00:00.000Z',
    lastSeenAt: '2026-12-08T10:00:00.000Z',
    missingSince: null,
    tags: [],
    hasNotes: false,
    ...overrides,
  };
  return {
    ...base,
    files: [
      {
        id: base.id,
        path: base.path,
        name: base.name,
        size: base.size,
        mtimeMs: base.mtimeMs,
        hash: base.hash,
        status: base.status,
        missingSince: base.missingSince,
        parts: [],
      },
    ],
    ...overrides,
  };
}

const benchy = model({ id: 1, name: 'benchy.stl' });
const gear = model({
  id: 2,
  name: 'gear-set.3mf',
  size: 1_800_000,
  path: '/models/mech/gear-set.3mf',
});
const clip = model({
  id: 3,
  name: 'cable-clip.stl',
  status: 'missing',
  missingSince: '2026-12-05T12:00:00.000Z',
});

const noChanges: ScanSummary = {
  added: 0,
  updated: 0,
  moved: 0,
  restored: 0,
  markedMissing: 0,
  unchanged: 0,
  errors: [],
};

const plainFolder: Folder = {
  id: 1,
  path: '/models/boats',
  recursive: true,
  extensions: ['.stl'],
  autoScan: true,
  rescanMinutes: null,
  createdAt: '2026-12-01T10:00:00.000Z',
};

const home: BrowseResponse = {
  path: '/home/robert',
  parent: '/home',
  folders: ['models', 'Documents'],
};

function folderSummary(overrides: Partial<FolderSummary> = {}): FolderSummary {
  return {
    ...plainFolder,
    modelCount: 142,
    missingCount: 0,
    watching: true,
    watchError: null,
    nextRescanAt: null,
    ...overrides,
  };
}

function goTo(hash: string) {
  act(() => {
    window.location.hash = hash;
    window.dispatchEvent(new HashChangeEvent('hashchange'));
  });
}

function fakeApi(overrides: Partial<LibraryApi> = {}): LibraryApi {
  return {
    listModels: vi.fn().mockResolvedValue([benchy, gear, clip]),
    getAuth: () =>
      Promise.resolve({ configured: false, signedIn: false, canChange: true, canSetUp: true }),
    setUpPassword: vi.fn(),
    signIn: vi.fn(),
    signOut: vi.fn(),
    listSamples: vi.fn().mockResolvedValue([]),
    scan: vi.fn().mockResolvedValue(noChanges),
    listFolders: vi.fn().mockResolvedValue([]),
    addFolder: vi.fn().mockResolvedValue(plainFolder),
    removeFolder: vi.fn().mockResolvedValue({ removedModels: 142 }),
    browse: vi.fn().mockResolvedValue(home),
    setFolderAutoScan: vi.fn().mockResolvedValue(folderSummary()),
    updateFolder: vi.fn(),
    listNotes: vi.fn().mockResolvedValue([]),
    getNotes: vi.fn().mockResolvedValue(''),
    setNotes: vi.fn(),
    listTags: vi.fn().mockResolvedValue([]),
    createTag: vi.fn(),
    renameTag: vi.fn(),
    deleteTag: vi.fn(),
    addModelTag: vi.fn(),
    removeModelTag: vi.fn(),
    subscribe: vi.fn().mockReturnValue(() => undefined),
    fileUrl: (file) => `/files/${file.id}`,
    partUrl: (_file, part) => `/parts/${part.id}`,
    getFileInfo: vi.fn().mockResolvedValue({ info: null, pictures: [] }),
    pictureUrl: (file, picture) => `/pictures/${file.id}/${picture.index}`,
    getPartInfo: async () => ({ info: null, pictures: [] }),
    getGcodeInfo: async () => ({ info: null }),
    getSettings: async () => ({ thumbnailMaxMb: 50 }),
    saveSettings: async (settings) => ({ settings }),
    partPictureUrl: (part, picture) => `/part-pictures/${part.id}/${picture.index}`,
    thumbnailUrl: (model) => `/thumbs/${model.hash}`,
    partThumbnailUrl: (part) => `/thumbs/${part.thumbnail}`,
    ...overrides,
  };
}

beforeEach(() => {
  localStorage.clear();
  window.location.hash = '';
});

afterEach(() => {
  cleanup();
});

describe('library view', () => {
  it('shows a loading message, then the models as cards with counts on the tabs', async () => {
    render(<App api={fakeApi()} />);

    expect(screen.getByRole('status').textContent).toBe('Loading your library…');
    expect(await screen.findByText('benchy.stl')).toBeTruthy();
    expect(screen.getByText('gear-set.3mf')).toBeTruthy();
    expect(screen.getByText('cable-clip.stl')).toBeTruthy();

    expect(screen.getByRole('button', { name: 'All 3' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Present 2' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Missing 1' })).toBeTruthy();
    expect(screen.getByText('4.2 MB')).toBeTruthy();
    expect(screen.getAllByText('boats')).toHaveLength(2);
    expect(screen.getByText('mech')).toBeTruthy();
  });

  it('marks missing models with the date they went missing', async () => {
    render(<App api={fakeApi()} />);

    expect(await screen.findByText(/^Missing since /)).toBeTruthy();
  });

  it('filters by status', async () => {
    render(<App api={fakeApi()} />);
    await screen.findByText('benchy.stl');

    fireEvent.click(screen.getByRole('button', { name: 'Missing 1' }));
    expect(screen.queryByText('benchy.stl')).toBeNull();
    expect(screen.getByText('cable-clip.stl')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Present 2' }));
    expect(screen.getByText('benchy.stl')).toBeTruthy();
    expect(screen.queryByText('cable-clip.stl')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'All 3' }));
    expect(screen.getByText('cable-clip.stl')).toBeTruthy();
  });

  it('changes the size of the cards with the slider, and remembers it', async () => {
    const first = render(<App api={fakeApi()} />);
    await screen.findByText('benchy.stl');
    const grid = () => document.querySelector('ul.grid') as HTMLElement;
    const slider = screen.getByRole('slider', { name: 'Thumbnail size' });
    expect(slider.getAttribute('aria-valuetext')).toBe('5 per row');
    expect(grid().style.getPropertyValue('--grid-columns')).toBe('5');

    fireEvent.change(slider, { target: { value: '4' } });

    expect(slider.getAttribute('aria-valuetext')).toBe('2 per row');
    expect(grid().style.getPropertyValue('--grid-columns')).toBe('2');
    fireEvent.change(slider, { target: { value: '0' } });
    expect(grid().style.getPropertyValue('--grid-columns')).toBe('10');

    first.unmount();
    render(<App api={fakeApi()} />);
    await screen.findByText('benchy.stl');
    expect(
      screen.getByRole('slider', { name: 'Thumbnail size' }).getAttribute('aria-valuetext'),
    ).toBe('10 per row');
  });

  it('has no size slider in the list view, where there are no thumbnails', async () => {
    render(<App api={fakeApi()} />);
    await screen.findByText('benchy.stl');

    fireEvent.click(screen.getByRole('button', { name: 'List' }));

    expect(screen.queryByRole('slider')).toBeNull();
  });

  it('switches to a list and remembers the choice', async () => {
    const first = render(<App api={fakeApi()} />);
    await screen.findByText('benchy.stl');
    expect(screen.queryByRole('table')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'List' }));

    const table = screen.getByRole('table');
    expect(within(table).getByText('benchy.stl')).toBeTruthy();
    expect(within(table).getByText('/models/mech')).toBeTruthy();
    expect(within(table).getAllByRole('row')).toHaveLength(4);
    expect(screen.getByRole('button', { name: 'List' }).getAttribute('aria-pressed')).toBe('true');

    first.unmount();
    render(<App api={fakeApi()} />);
    expect(await screen.findByRole('table')).toBeTruthy();
  });
});

describe('empty states', () => {
  it('invites you to start a library when there are no models', async () => {
    render(<App api={fakeApi({ listModels: vi.fn().mockResolvedValue([]) })} />);

    expect(await screen.findByRole('heading', { name: 'Start your library' })).toBeTruthy();
  });

  it('says so when nothing is missing', async () => {
    render(<App api={fakeApi({ listModels: vi.fn().mockResolvedValue([benchy]) })} />);
    await screen.findByText('benchy.stl');

    fireEvent.click(screen.getByRole('button', { name: 'Missing 0' }));

    expect(screen.getByRole('heading', { name: 'Nothing is missing' })).toBeTruthy();
  });
});

describe('scanning', () => {
  it('scans, reports what changed, and shows the new models', async () => {
    const newModel = model({ id: 4, name: 'phone-stand.stl' });
    const listModels = vi
      .fn()
      .mockResolvedValueOnce([benchy])
      .mockResolvedValue([benchy, newModel]);
    const scan = vi.fn().mockResolvedValue({ ...noChanges, added: 1 });
    render(<App api={fakeApi({ listModels, scan })} />);
    await screen.findByText('benchy.stl');

    fireEvent.click(screen.getByRole('button', { name: 'Scan now' }));

    expect(await screen.findByText('Scan finished: 1 added')).toBeTruthy();
    expect(await screen.findByText('phone-stand.stl')).toBeTruthy();
    expect(scan).toHaveBeenCalledTimes(1);
    expect(listModels).toHaveBeenCalledTimes(2);
    expect(screen.getByRole('button', { name: 'Scan now' })).toBeTruthy();
  });

  it('shows problems the scan ran into', async () => {
    const scan = vi
      .fn()
      .mockResolvedValue({ ...noChanges, errors: ['Cannot read folder /mnt/nas: EACCES'] });
    render(<App api={fakeApi({ scan })} />);
    await screen.findByText('benchy.stl');

    fireEvent.click(screen.getByRole('button', { name: 'Scan now' }));

    expect(await screen.findByText('Cannot read folder /mnt/nas: EACCES')).toBeTruthy();
  });

  it('shows why a scan failed', async () => {
    const scan = vi.fn().mockRejectedValue(new Error('a scan is already running'));
    render(<App api={fakeApi({ scan })} />);
    await screen.findByText('benchy.stl');

    fireEvent.click(screen.getByRole('button', { name: 'Scan now' }));

    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('a scan is already running');
  });
});

describe('when the server cannot be reached', () => {
  it('explains the problem and recovers when you try again', async () => {
    const listModels = vi
      .fn()
      .mockRejectedValueOnce(new Error('Failed to fetch'))
      .mockResolvedValue([benchy]);
    render(<App api={fakeApi({ listModels })} />);

    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('Couldn’t load your models');
    expect(alert.textContent).toContain('Failed to fetch');

    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));

    expect(await screen.findByText('benchy.stl')).toBeTruthy();
    expect(screen.queryByRole('alert')).toBeNull();
  });
});

describe('sample models', () => {
  const cone = model({
    id: -1,
    name: 'traffic-cone.stl',
    path: '/app/samples/traffic-cone.stl',
    source: 'sample',
  });

  it('shows the samples, with a note, while the library is empty', async () => {
    const api = fakeApi({
      listModels: vi.fn().mockResolvedValue([]),
      listSamples: vi.fn().mockResolvedValue([cone]),
    });
    render(<App api={api} />);

    expect(await screen.findByText('traffic-cone.stl')).toBeTruthy();
    expect(screen.getByText('Sample')).toBeTruthy();
    expect(screen.getByText(/These are sample models/)).toBeTruthy();
    expect(screen.queryByRole('checkbox', { name: 'Show samples' })).toBeNull();
    expect(screen.queryByRole('heading', { name: 'Start your library' })).toBeNull();
  });

  it('hides the samples once the library has models, unless you turn them on', async () => {
    const api = fakeApi({ listSamples: vi.fn().mockResolvedValue([cone]) });
    render(<App api={api} />);
    await screen.findByText('benchy.stl');

    expect(screen.queryByText('traffic-cone.stl')).toBeNull();
    expect(screen.queryByText(/These are sample models/)).toBeNull();
    expect(screen.getByRole('button', { name: 'All 3' })).toBeTruthy();
    expect(screen.queryByRole('checkbox', { name: 'Show samples' })).toBeNull();

    goTo('#/settings');
    fireEvent.click(screen.getByRole('checkbox', { name: 'Show samples' }));
    goTo('#/');

    expect(screen.getByText('traffic-cone.stl')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'All 4' })).toBeTruthy();
    expect(screen.queryByText(/These are sample models/)).toBeNull();
  });

  it('remembers that you turned the samples on', async () => {
    const api = fakeApi({ listSamples: vi.fn().mockResolvedValue([cone]) });
    const first = render(<App api={api} />);
    await screen.findByText('benchy.stl');
    goTo('#/settings');
    fireEvent.click(screen.getByRole('checkbox', { name: 'Show samples' }));
    first.unmount();
    window.location.hash = '';

    render(<App api={api} />);

    expect(await screen.findByText('traffic-cone.stl')).toBeTruthy();
  });

  it('marks samples in the list view too', async () => {
    const api = fakeApi({
      listModels: vi.fn().mockResolvedValue([]),
      listSamples: vi.fn().mockResolvedValue([cone]),
    });
    localStorage.setItem('layerloft.view', 'list');
    render(<App api={api} />);

    const table = await screen.findByRole('table');

    expect(within(table).getByText('Sample')).toBeTruthy();
  });

  it('still shows the library when the samples cannot be loaded', async () => {
    const api = fakeApi({ listSamples: vi.fn().mockRejectedValue(new Error('nope')) });
    render(<App api={api} />);

    expect(await screen.findByText('benchy.stl')).toBeTruthy();
    expect(screen.queryByRole('alert')).toBeNull();
  });
});

describe('settings page', () => {
  it('opens from the header and goes back to the library', async () => {
    render(<App api={fakeApi()} />);
    await screen.findByText('benchy.stl');

    expect(screen.getByRole('link', { name: 'Settings' }).getAttribute('href')).toBe('#/settings');
    goTo('#/settings');

    expect(screen.getByRole('heading', { name: 'Settings' })).toBeTruthy();
    expect(screen.queryByText('benchy.stl')).toBeNull();
    expect(screen.getByRole('link', { name: 'Library' }).getAttribute('href')).toBe('#/');

    goTo('#/');

    expect(await screen.findByText('benchy.stl')).toBeTruthy();
    expect(screen.queryByRole('heading', { name: 'Settings' })).toBeNull();
  });

  it('opens straight to settings from the address', async () => {
    window.location.hash = '#/settings';
    render(<App api={fakeApi()} />);

    expect(await screen.findByRole('heading', { name: 'Watched folders' })).toBeTruthy();
  });

  it('links to settings from the empty library', async () => {
    render(<App api={fakeApi({ listModels: vi.fn().mockResolvedValue([]) })} />);

    const heading = await screen.findByRole('heading', { name: 'Start your library' });
    const link = within(heading.parentElement as HTMLElement).getByRole('link', {
      name: 'Settings',
    });

    expect(link.getAttribute('href')).toBe('#/settings');
  });

  it('lists the watched folders with their model counts', async () => {
    const api = fakeApi({
      listFolders: vi.fn().mockResolvedValue([
        folderSummary(),
        folderSummary({
          id: 2,
          path: '/mnt/nas/stl',
          recursive: false,
          modelCount: 1,
          missingCount: 1,
        }),
      ]),
    });
    render(<App api={api} />);
    goTo('#/settings');

    expect(await screen.findByText('/models/boats')).toBeTruthy();
    expect(screen.getByText('Includes subfolders · 142 models')).toBeTruthy();
    expect(screen.getByText('This folder only · 1 model · 1 missing')).toBeTruthy();
  });

  it('says so when there are no watched folders', async () => {
    render(<App api={fakeApi()} />);
    goTo('#/settings');

    expect(await screen.findByText(/No watched folders yet/)).toBeTruthy();
  });

  it('shows why the folders could not be loaded, and recovers on retry', async () => {
    const listFolders = vi
      .fn()
      .mockRejectedValueOnce(new Error('server is down'))
      .mockResolvedValue([folderSummary()]);
    render(<App api={fakeApi({ listFolders })} />);
    goTo('#/settings');

    expect(await screen.findByText(/server is down/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));

    expect(await screen.findByText('/models/boats')).toBeTruthy();
  });

  it('asks before removing a folder, then removes it and reloads the library', async () => {
    const listFolders = vi.fn().mockResolvedValueOnce([folderSummary()]).mockResolvedValue([]);
    const api = fakeApi({ listFolders });
    render(<App api={api} />);
    goTo('#/settings');
    await screen.findByText('/models/boats');

    fireEvent.click(screen.getByRole('button', { name: 'Remove /models/boats' }));

    expect(screen.getByText(/Its 142 models will be removed from Layerloft/)).toBeTruthy();
    expect(api.removeFolder).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'Remove folder' }));

    expect(await screen.findByText(/142 models removed from Layerloft/)).toBeTruthy();
    expect(api.removeFolder).toHaveBeenCalledWith(1);
    expect(screen.queryByText('/models/boats')).toBeNull();
    expect(vi.mocked(api.listModels).mock.calls.length).toBeGreaterThan(1);
  });

  it('keeps the folder when you cancel the removal', async () => {
    const api = fakeApi({ listFolders: vi.fn().mockResolvedValue([folderSummary()]) });
    render(<App api={api} />);
    goTo('#/settings');
    await screen.findByText('/models/boats');

    fireEvent.click(screen.getByRole('button', { name: 'Remove /models/boats' }));
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));

    expect(api.removeFolder).not.toHaveBeenCalled();
    expect(screen.queryByText(/will be removed from Layerloft/)).toBeNull();
  });

  it('shows why a folder could not be removed', async () => {
    const api = fakeApi({
      listFolders: vi.fn().mockResolvedValue([folderSummary()]),
      removeFolder: vi.fn().mockRejectedValue(new Error('there is no watched folder with this id')),
    });
    render(<App api={api} />);
    goTo('#/settings');
    await screen.findByText('/models/boats');

    fireEvent.click(screen.getByRole('button', { name: 'Remove /models/boats' }));
    fireEvent.click(screen.getByRole('button', { name: 'Remove folder' }));

    expect(await screen.findByText(/Couldn’t remove this folder/)).toBeTruthy();
    expect(screen.getByText('/models/boats')).toBeTruthy();
  });
});

describe('adding a folder', () => {
  async function openPicker(api: LibraryApi) {
    render(<App api={api} />);
    goTo('#/settings');
    fireEvent.click(await screen.findByRole('button', { name: 'Add folder' }));
    await screen.findByRole('group', { name: 'Choose a folder' });
  }

  function pickerAdd() {
    const picker = screen.getByRole('group', { name: 'Choose a folder' });
    return within(picker).getByRole('button', { name: 'Add folder' });
  }

  it('starts in the home folder and lists its sub-folders', async () => {
    const api = fakeApi();
    await openPicker(api);

    expect(await screen.findByRole('button', { name: 'models' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Documents' })).toBeTruthy();
    expect((screen.getByRole('textbox', { name: 'Folder path' }) as HTMLInputElement).value).toBe(
      '/home/robert',
    );
    expect(api.browse).toHaveBeenCalledWith();
  });

  it('opens a sub-folder, goes up, and adds the folder that is shown', async () => {
    const browse = vi.fn().mockImplementation((path?: string): Promise<BrowseResponse> => {
      if (path === '/home/robert/models') {
        return Promise.resolve({ path, parent: '/home/robert', folders: ['boats'] });
      }
      return Promise.resolve(home);
    });
    const api = fakeApi({ browse });
    await openPicker(api);

    fireEvent.click(await screen.findByRole('button', { name: 'models' }));
    expect(await screen.findByRole('button', { name: 'boats' })).toBeTruthy();
    expect((screen.getByRole('textbox', { name: 'Folder path' }) as HTMLInputElement).value).toBe(
      '/home/robert/models',
    );

    fireEvent.click(screen.getByRole('button', { name: 'Up' }));
    expect(await screen.findByRole('button', { name: 'Documents' })).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'models' }));
    await screen.findByRole('button', { name: 'boats' });
    fireEvent.click(pickerAdd());

    expect(await screen.findByText(/Folder added/)).toBeTruthy();
    expect(api.addFolder).toHaveBeenCalledWith('/home/robert/models', true);
    expect(screen.queryByRole('group', { name: 'Choose a folder' })).toBeNull();
  });

  it('can leave out subfolders', async () => {
    const api = fakeApi();
    await openPicker(api);
    await screen.findByRole('button', { name: 'models' });

    fireEvent.click(screen.getByRole('checkbox', { name: 'Include subfolders' }));
    fireEvent.click(pickerAdd());

    await screen.findByText(/Folder added/);
    expect(api.addFolder).toHaveBeenCalledWith('/home/robert', false);
  });

  it('checks a typed path and says when the folder does not exist', async () => {
    const browse = vi.fn().mockImplementation((path?: string): Promise<BrowseResponse> => {
      if (path === '/nope') return Promise.reject(new Error('path is not a folder'));
      return Promise.resolve(home);
    });
    await openPicker(fakeApi({ browse }));
    await screen.findByRole('button', { name: 'models' });

    fireEvent.change(screen.getByRole('textbox', { name: 'Folder path' }), {
      target: { value: '/nope' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Open' }));

    expect(await screen.findByText(/That folder doesn’t exist or can’t be read/)).toBeTruthy();
    expect(screen.getByRole('button', { name: 'models' })).toBeTruthy();
  });

  it('shows why the server refused to add the folder, and keeps the picker open', async () => {
    const api = fakeApi({
      addFolder: vi
        .fn()
        .mockRejectedValue(new Error('path is not a folder that the server can read')),
    });
    await openPicker(api);
    await screen.findByRole('button', { name: 'models' });

    fireEvent.change(screen.getByRole('textbox', { name: 'Folder path' }), {
      target: { value: '/gone' },
    });
    fireEvent.click(pickerAdd());

    expect(await screen.findByText(/Couldn’t add this folder/)).toBeTruthy();
    expect(screen.getByRole('group', { name: 'Choose a folder' })).toBeTruthy();
  });

  it('closes the picker on cancel without adding anything', async () => {
    const api = fakeApi();
    await openPicker(api);

    fireEvent.click(
      within(screen.getByRole('group', { name: 'Choose a folder' })).getByRole('button', {
        name: 'Cancel',
      }),
    );

    expect(screen.queryByRole('group', { name: 'Choose a folder' })).toBeNull();
    expect(api.addFolder).not.toHaveBeenCalled();
  });
});

describe('auto-scan', () => {
  it('shows whether each folder is being watched', async () => {
    const api = fakeApi({
      listFolders: vi.fn().mockResolvedValue([
        folderSummary(),
        folderSummary({ id: 2, path: '/mnt/nas/stl', autoScan: false, watching: false }),
        folderSummary({
          id: 3,
          path: '/mnt/gone',
          watching: false,
          watchError: 'The folder could not be found.',
        }),
      ]),
    });
    render(<App api={api} />);
    goTo('#/settings');

    expect(await screen.findByText('Watching for changes')).toBeTruthy();
    expect(screen.getByText('Updates when you select Scan now')).toBeTruthy();
    expect(
      screen.getByText('Can’t watch this folder. The folder could not be found.'),
    ).toBeTruthy();
    const on = screen.getByRole('checkbox', { name: 'Auto-scan /models/boats' });
    const off = screen.getByRole('checkbox', { name: 'Auto-scan /mnt/nas/stl' });
    expect((on as HTMLInputElement).checked).toBe(true);
    expect((off as HTMLInputElement).checked).toBe(false);
  });

  it('shows a folder\u2019s scan schedule, and nothing for a folder without one', async () => {
    const soon = new Date(Date.now() + 40 * 60_000).toISOString();
    const api = fakeApi({
      listFolders: vi
        .fn()
        .mockResolvedValue([
          folderSummary({ rescanMinutes: 60, nextRescanAt: soon }),
          folderSummary({ id: 2, path: '/mnt/nas/stl', autoScan: false, watching: false }),
        ]),
    });
    render(<App api={api} />);
    goTo('#/settings');

    expect(await screen.findByText(/^Rescans every hour\. Next scan about /)).toBeTruthy();
    expect(screen.getAllByText(/Rescans every/)).toHaveLength(1);
  });

  it('says a folder is rescanned on its schedule after the options are saved', async () => {
    const withSchedule = folderSummary({ autoScan: false, watching: false, rescanMinutes: 15 });
    const listFolders = vi
      .fn()
      .mockResolvedValueOnce([folderSummary({ autoScan: false, watching: false })])
      .mockResolvedValue([withSchedule]);
    const updateFolder = vi.fn().mockResolvedValue({ ...withSchedule, removedModels: 0 });
    render(<App api={fakeApi({ listFolders, updateFolder })} />);
    goTo('#/settings');
    fireEvent.click(await screen.findByRole('button', { name: /Options/ }));
    fireEvent.change(screen.getByRole('combobox', { name: /Rescan on a schedule/ }), {
      target: { value: '15' },
    });

    fireEvent.click(screen.getByRole('button', { name: 'Save options' }));

    expect(
      await screen.findByText(
        'Options saved. Layerloft rescans every 15 minutes. Select Scan now to pick up new files sooner.',
      ),
    ).toBeTruthy();
    expect(screen.queryByText('Options saved. Select Scan now to pick up new files.')).toBeNull();
  });

  it('turns auto-scan off and on for a folder, then reloads the list', async () => {
    const listFolders = vi
      .fn()
      .mockResolvedValueOnce([folderSummary()])
      .mockResolvedValue([folderSummary({ autoScan: false, watching: false })]);
    const api = fakeApi({ listFolders });
    render(<App api={api} />);
    goTo('#/settings');
    await screen.findByText('Watching for changes');

    fireEvent.click(screen.getByRole('checkbox', { name: 'Auto-scan /models/boats' }));

    expect(await screen.findByText('Updates when you select Scan now')).toBeTruthy();
    expect(api.setFolderAutoScan).toHaveBeenCalledWith(1, false);
  });

  it('shows why auto-scan could not be changed', async () => {
    const api = fakeApi({
      listFolders: vi.fn().mockResolvedValue([folderSummary()]),
      setFolderAutoScan: vi.fn().mockRejectedValue(new Error('there is no watched folder')),
    });
    render(<App api={api} />);
    goTo('#/settings');
    await screen.findByText('Watching for changes');

    fireEvent.click(screen.getByRole('checkbox', { name: 'Auto-scan /models/boats' }));

    expect(await screen.findByText(/Couldn’t change auto-scan for this folder/)).toBeTruthy();
  });

  it('says to select Scan now after adding a folder with auto-scan off', async () => {
    const api = fakeApi({
      addFolder: vi.fn().mockResolvedValue({ ...plainFolder, autoScan: false }),
    });
    render(<App api={api} />);
    goTo('#/settings');
    fireEvent.click(await screen.findByRole('button', { name: 'Add folder' }));
    await screen.findByRole('button', { name: 'models' });

    fireEvent.click(
      within(screen.getByRole('group', { name: 'Choose a folder' })).getByRole('button', {
        name: 'Add folder',
      }),
    );

    expect(await screen.findByText(/Select Scan now to find its models/)).toBeTruthy();
  });

  it('reloads the library and the folder list when the server reports a change', async () => {
    let notify: () => void = () => undefined;
    const subscribe = vi.fn().mockImplementation((onChange: () => void) => {
      notify = onChange;
      return () => undefined;
    });
    const api = fakeApi({ subscribe });
    render(<App api={api} />);
    await screen.findByText('benchy.stl');
    goTo('#/settings');
    await screen.findByText(/No watched folders yet/);
    const modelCalls = vi.mocked(api.listModels).mock.calls.length;
    const folderCalls = vi.mocked(api.listFolders).mock.calls.length;

    act(() => notify());

    await vi.waitFor(() => {
      expect(vi.mocked(api.listModels).mock.calls.length).toBeGreaterThan(modelCalls);
      expect(vi.mocked(api.listFolders).mock.calls.length).toBeGreaterThan(folderCalls);
    });
  });

  it('stops listening when the page closes', async () => {
    const unsubscribe = vi.fn();
    const api = fakeApi({ subscribe: vi.fn().mockReturnValue(unsubscribe) });
    const view = render(<App api={api} />);
    await screen.findByText('benchy.stl');

    view.unmount();

    expect(unsubscribe).toHaveBeenCalled();
  });
});

describe('model page', () => {
  const puzzle = model({
    id: 7,
    name: 'puzzle-box.zip',
    path: '/models/puzzles/puzzle-box.zip',
    size: 78_500_000,
    files: [
      {
        id: 7,
        path: '/models/puzzles/puzzle-box.zip',
        name: 'puzzle-box.zip',
        size: 78_500_000,
        mtimeMs: 1_700_000_000_000,
        hash: 'hash-7',
        status: 'present',
        missingSince: null,
        parts: [
          { id: 1, name: 'box_BASE.3mf', size: 24_700_000, thumbnail: 't1' },
          { id: 2, name: 'box_LID.3mf', size: 33_000_000, thumbnail: 't2' },
          { id: 3, name: 'parts/hinge.stl', size: 21_400_000, thumbnail: 't3' },
        ],
      },
    ],
  });
  const missingModel = model({
    id: 9,
    name: 'lost.stl',
    status: 'missing',
    missingSince: '2026-12-05T10:00:00.000Z',
    files: [
      {
        id: 9,
        path: '/models/boats/lost.stl',
        name: 'lost.stl',
        size: 4_200_000,
        mtimeMs: 1_700_000_000_000,
        hash: 'hash-9',
        status: 'missing',
        missingSince: '2026-12-05T10:00:00.000Z',
        parts: [],
      },
    ],
  });
  const sample = model({
    id: -1,
    name: 'traffic-cone.stl',
    source: 'sample',
    path: '/app/samples/traffic-cone.stl',
  });

  function apiWith(models: Model[], samples: Model[] = []): LibraryApi {
    return fakeApi({
      listModels: vi.fn().mockResolvedValue(models),
      listSamples: vi.fn().mockResolvedValue(samples),
    });
  }

  it('opens from the name on a card and from the name in the list', async () => {
    render(<App api={apiWith([benchy, puzzle])} />);

    const card = await screen.findByRole('link', { name: 'benchy.stl' });
    expect(card.getAttribute('href')).toBe('#/model/1');

    fireEvent.click(screen.getByRole('button', { name: 'List' }));

    const row = screen.getByRole('link', { name: 'puzzle-box.zip' });
    expect(row.getAttribute('href')).toBe('#/model/7');
  });

  it('shows a model with one file', async () => {
    window.location.hash = '#/model/1';
    render(<App api={apiWith([benchy, puzzle])} />);

    expect(await screen.findByRole('heading', { name: 'benchy.stl' })).toBeTruthy();
    expect(screen.getByText('Present').parentElement?.textContent).toBe('Present · 4.2 MB');
    expect(screen.getByText('/models/boats')).toBeTruthy();
    expect(screen.queryByText(/model files?/)).toBeNull();

    const table = screen.getByRole('table', { name: 'Files in benchy.stl' });
    const rows = within(table).getAllByRole('row');
    expect(rows).toHaveLength(2);
    expect(
      within(rows[1] as HTMLElement)
        .getByRole('rowheader')
        .getAttribute('title'),
    ).toBe('/models/boats/benchy.stl');
    expect(screen.queryByRole('link', { name: 'benchy.stl' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Grid' })).toBeNull();
  });

  it('lists the model files inside a zip under the zip', async () => {
    window.location.hash = '#/model/7';
    render(<App api={apiWith([benchy, puzzle])} />);

    expect(await screen.findByRole('heading', { name: 'puzzle-box.zip' })).toBeTruthy();
    expect(screen.getByText(/3 model files/)).toBeTruthy();

    const table = screen.getByRole('table', { name: 'Files in puzzle-box.zip' });
    const rows = within(table).getAllByRole('row');
    expect(rows.map((row) => row.textContent)).toEqual([
      'NameTypeSize',
      'puzzle-box.zipZIP78.5 MB',
      'box_BASE.3mf3MF24.7 MB',
      'box_LID.3mf3MF33.0 MB',
      'parts/hinge.stlSTL21.4 MB',
    ]);
  });

  it('marks a missing model and its missing file', async () => {
    window.location.hash = '#/model/9';
    render(<App api={apiWith([missingModel])} />);

    expect(await screen.findByRole('heading', { name: 'lost.stl' })).toBeTruthy();
    expect(screen.getAllByText(/Missing since Dec 5/)).toHaveLength(2);
  });

  it('opens a sample, without a folder or dates', async () => {
    window.location.hash = '#/model/-1';
    render(<App api={apiWith([benchy], [sample])} />);

    expect(await screen.findByRole('heading', { name: /traffic-cone\.stl/ })).toBeTruthy();
    expect(screen.getByText('Sample')).toBeTruthy();
    expect(screen.queryByText('Folder')).toBeNull();
    expect(screen.queryByText('First seen')).toBeNull();
  });

  it('says so when the model is not in the library, and links back', async () => {
    window.location.hash = '#/model/404';
    render(<App api={apiWith([benchy])} />);

    expect(await screen.findByText('This model isn’t in your library.')).toBeTruthy();
    expect(screen.getByRole('link', { name: '← Library' }).getAttribute('href')).toBe('#/');
  });

  it('goes back to the library with the same filter and view', async () => {
    render(<App api={apiWith([benchy, missingModel])} />);
    await screen.findByText('benchy.stl');
    fireEvent.click(screen.getByRole('button', { name: /Missing/ }));
    expect(screen.queryByText('benchy.stl')).toBeNull();

    expect(window.location.hash).toBe('#/?show=missing');

    goTo('#/model/9');
    expect(await screen.findByRole('heading', { name: 'lost.stl' })).toBeTruthy();
    const back = screen.getByRole('link', { name: '← Library' });
    expect(back.getAttribute('href')).toBe('#/?show=missing');
    goTo(back.getAttribute('href')!);

    expect(await screen.findByRole('link', { name: 'lost.stl' })).toBeTruthy();
    expect(screen.queryByText('benchy.stl')).toBeNull();
  });

  it('follows the address between pages', async () => {
    render(<App api={apiWith([benchy])} />);
    await screen.findByText('benchy.stl');

    goTo('#/model/1');
    expect(screen.getByRole('heading', { name: 'benchy.stl' })).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Settings' }).getAttribute('href')).toBe('#/settings');

    goTo('#/model/not-a-number');
    expect(screen.queryByRole('heading', { name: 'benchy.stl' })).toBeNull();
    expect(screen.getByRole('link', { name: 'benchy.stl' })).toBeTruthy();
  });
});

describe('demo mode', () => {
  const sampleCone = model({
    id: -1,
    name: 'traffic-cone.stl',
    source: 'sample',
    path: 'samples/traffic-cone.stl',
  });

  function demoApi(): LibraryApi {
    return fakeApi({
      listModels: vi.fn().mockResolvedValue([]),
      listSamples: vi.fn().mockResolvedValue([sampleCone]),
    });
  }

  it('opens a sample, and goes back to the library', async () => {
    render(<App api={demoApi()} />);
    await screen.findByRole('link', { name: 'traffic-cone.stl' });

    goTo('#/model/-1');

    expect(screen.getByRole('heading', { name: /traffic-cone\.stl/ })).toBeTruthy();
    expect(screen.getByRole('link', { name: '← Library' }).getAttribute('href')).toBe('#/');
  });

  it('shows the Scan now button and the add-a-folder hint, like the real app', async () => {
    render(<App api={demoApi()} />);

    expect(await screen.findByRole('button', { name: 'Scan now' })).toBeTruthy();
    expect(screen.getByText(/Add a watched folder/)).toBeTruthy();
  });

  it('has a banner that says nothing is saved', () => {
    render(<DemoBanner />);

    expect(screen.getByRole('note').textContent).toBe(
      'Demo: the sample models stand in for a folder on your computer, and everything works as in Layerloft. Nothing is saved, so reloading the page starts over.',
    );
  });
});
