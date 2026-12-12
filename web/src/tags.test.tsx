import type { Model, Tag, TagSummary } from '@layerloft/shared';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from './App';
import type { LibraryApi } from './api';
import { createDemoApi } from './demoApi';

const calibration: Tag = { id: 1, name: 'Calibration' };
const cosplay: Tag = { id: 2, name: 'Cosplay' };

function model(id: number, name: string, tags: Tag[] = [], extra: Partial<Model> = {}): Model {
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
    tags,
    hasNotes: false,
    ...extra,
  };
}

const both = model(1, 'cone.stl', [calibration, cosplay]);
const onlyCalibration = model(2, 'cube.stl', [calibration]);
const plain = model(3, 'plain.stl');

const tagSummaries: TagSummary[] = [
  { ...calibration, modelCount: 2 },
  { ...cosplay, modelCount: 1 },
];

function fakeApi(overrides: Partial<LibraryApi> = {}): LibraryApi {
  return {
    listModels: vi.fn().mockResolvedValue([both, onlyCalibration, plain]),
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
    listNotes: vi.fn().mockResolvedValue([]),
    getNotes: vi.fn().mockResolvedValue(''),
    setNotes: vi.fn(),
    listTags: vi.fn().mockResolvedValue(tagSummaries),
    createTag: vi.fn(),
    renameTag: vi.fn(),
    deleteTag: vi.fn(),
    addModelTag: vi.fn().mockResolvedValue([calibration]),
    removeModelTag: vi.fn().mockResolvedValue([]),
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

const names = () =>
  screen
    .getAllByRole('link')
    .map((link) => link.textContent)
    .filter((text) => text?.endsWith('.stl'));

describe('tag filter in the library', () => {
  it('shows the tags that models have, with how many, and tags on the cards', async () => {
    render(<App api={fakeApi()} />);
    expect(await screen.findByText('cone.stl')).toBeTruthy();

    const filter = screen.getByRole('group', { name: 'Filter by tag' });
    expect(within(filter).getByRole('button', { name: 'Calibration 2' })).toBeTruthy();
    expect(within(filter).getByRole('button', { name: 'Cosplay 1' })).toBeTruthy();

    const cards = screen.getAllByRole('listitem').filter((item) => item.className.includes('card'));
    expect(within(cards[0]!).getByText('Calibration')).toBeTruthy();
    expect(within(cards[0]!).getByText('Cosplay')).toBeTruthy();
  });

  it('shows only models with every selected tag, and brings the rest back when cleared', async () => {
    render(<App api={fakeApi()} />);
    await screen.findByText('cone.stl');
    expect(names()).toEqual(['cone.stl', 'cube.stl', 'plain.stl']);

    fireEvent.click(screen.getByRole('button', { name: 'Calibration 2' }));
    expect(names()).toEqual(['cone.stl', 'cube.stl']);

    fireEvent.click(screen.getByRole('button', { name: 'Cosplay 1' }));
    expect(names()).toEqual(['cone.stl']);

    fireEvent.click(screen.getByRole('button', { name: 'Clear tags' }));
    expect(names()).toEqual(['cone.stl', 'cube.stl', 'plain.stl']);
  });

  it('says so when no model has all the selected tags', async () => {
    const lonely = model(4, 'lonely.stl', [cosplay]);
    render(
      <App
        api={fakeApi({
          listModels: vi.fn().mockResolvedValue([onlyCalibration, lonely]),
          listTags: vi.fn().mockResolvedValue([
            { ...calibration, modelCount: 1 },
            { ...cosplay, modelCount: 1 },
          ]),
        })}
      />,
    );
    await screen.findByText('cube.stl');
    fireEvent.click(screen.getByRole('button', { name: 'Calibration 1' }));
    fireEvent.click(screen.getByRole('button', { name: 'Cosplay 1' }));
    expect(screen.getByText('No models have all of these tags')).toBeTruthy();
  });

  it('lets go of a selected tag that was deleted, so the list does not stay empty', async () => {
    let changed: () => void = () => undefined;
    const listModels = vi
      .fn()
      .mockResolvedValueOnce([both, onlyCalibration, plain])
      .mockResolvedValue([{ ...both, tags: [] }, { ...onlyCalibration, tags: [] }, plain]);
    const listTags = vi.fn().mockResolvedValueOnce(tagSummaries).mockResolvedValue([]);
    render(
      <App
        api={fakeApi({
          listModels,
          listTags,
          subscribe: (onChange) => {
            changed = onChange;
            return () => undefined;
          },
        })}
      />,
    );
    await screen.findByText('cone.stl');
    fireEvent.click(screen.getByRole('button', { name: 'Cosplay 1' }));
    expect(names()).toEqual(['cone.stl']);

    // Someone deleted the tag, and the server says the library changed.
    await act(async () => changed());
    await waitFor(() => expect(names()).toEqual(['cone.stl', 'cube.stl', 'plain.stl']));
    expect(screen.queryByText('No models have all of these tags')).toBeNull();
  });

  it('has Untagged first, with how many models have no tag', async () => {
    render(<App api={fakeApi()} />);
    await screen.findByText('cone.stl');
    const filter = screen.getByRole('group', { name: 'Filter by tag' });
    const buttons = within(filter).getAllByRole('button');
    expect(buttons.map((button) => button.textContent)).toEqual([
      'Untagged 1',
      'Calibration 2',
      'Cosplay 1',
    ]);
  });

  it('shows only the models with no tag when Untagged is selected', async () => {
    render(<App api={fakeApi()} />);
    await screen.findByText('cone.stl');
    fireEvent.click(screen.getByRole('button', { name: 'Untagged 1' }));
    expect(names()).toEqual(['plain.stl']);
    expect(screen.getByRole('button', { name: 'Untagged 1' }).getAttribute('aria-pressed')).toBe(
      'true',
    );

    fireEvent.click(screen.getByRole('button', { name: 'Clear tags' }));
    expect(names()).toEqual(['cone.stl', 'cube.stl', 'plain.stl']);
  });

  it('switches between Untagged and the tags, never combining them', async () => {
    render(<App api={fakeApi()} />);
    await screen.findByText('cone.stl');
    fireEvent.click(screen.getByRole('button', { name: 'Calibration 2' }));
    fireEvent.click(screen.getByRole('button', { name: 'Cosplay 1' }));
    expect(names()).toEqual(['cone.stl']);

    fireEvent.click(screen.getByRole('button', { name: 'Untagged 1' }));
    expect(names()).toEqual(['plain.stl']);
    expect(screen.getByRole('button', { name: 'Calibration 2' }).getAttribute('aria-pressed')).toBe(
      'false',
    );

    fireEvent.click(screen.getByRole('button', { name: 'Cosplay 1' }));
    expect(names()).toEqual(['cone.stl']);
    expect(screen.getByRole('button', { name: 'Untagged 1' }).getAttribute('aria-pressed')).toBe(
      'false',
    );
  });

  it('does not count samples as untagged, and does not show them as untagged', async () => {
    localStorage.setItem('layerloft.showSamples', 'true');
    const sample = model(-1, 'sample.stl', [], { source: 'sample' });
    render(<App api={fakeApi({ listSamples: vi.fn().mockResolvedValue([sample]) })} />);
    await screen.findByText('sample.stl');
    fireEvent.click(screen.getByRole('button', { name: 'Untagged 1' }));
    expect(names()).toEqual(['plain.stl']);
  });

  it('keeps the filter bar while Untagged is on, even if the last tag is deleted', async () => {
    let changed: () => void = () => undefined;
    const listModels = vi
      .fn()
      .mockResolvedValueOnce([both, plain])
      .mockResolvedValue([{ ...both, tags: [] }, plain]);
    const listTags = vi.fn().mockResolvedValueOnce(tagSummaries).mockResolvedValue([]);
    render(
      <App
        api={fakeApi({
          listModels,
          listTags,
          subscribe: (onChange) => {
            changed = onChange;
            return () => undefined;
          },
        })}
      />,
    );
    await screen.findByText('cone.stl');
    fireEvent.click(screen.getByRole('button', { name: /^Untagged/ }));
    await act(async () => changed());
    await waitFor(() => expect(names()).toEqual(['cone.stl', 'plain.stl']));
    // It can still be switched off.
    fireEvent.click(screen.getByRole('button', { name: 'Clear tags' }));
    expect(screen.queryByRole('button', { name: 'Clear tags' })).toBeNull();
  });

  it('says so when every model has a tag', async () => {
    render(
      <App
        api={fakeApi({
          listModels: vi.fn().mockResolvedValue([both, onlyCalibration]),
        })}
      />,
    );
    await screen.findByText('cone.stl');
    fireEvent.click(screen.getByRole('button', { name: 'Untagged 0' }));
    expect(screen.getByText('Every model has a tag')).toBeTruthy();
    // The filter stays, so it can be switched off again.
    expect(screen.getByRole('button', { name: 'Clear tags' })).toBeTruthy();
  });

  it('combines with the Present and Missing tabs', async () => {
    const missing = model(5, 'gone.stl', [calibration], { status: 'missing' });
    render(
      <App
        api={fakeApi({
          listModels: vi.fn().mockResolvedValue([onlyCalibration, missing, plain]),
        })}
      />,
    );
    await screen.findByText('cube.stl');
    fireEvent.click(screen.getByRole('button', { name: 'Calibration 2' }));
    fireEvent.click(screen.getByRole('button', { name: /^Missing/ }));
    expect(names()).toEqual(['gone.stl']);
  });

  it('is not shown when there are no tags, and a tag with no models is not offered', async () => {
    render(
      <App
        api={fakeApi({
          listModels: vi.fn().mockResolvedValue([plain]),
          listTags: vi.fn().mockResolvedValue([{ id: 9, name: 'Unused', modelCount: 0 }]),
        })}
      />,
    );
    await screen.findByText('plain.stl');
    expect(screen.queryByRole('group', { name: 'Filter by tag' })).toBeNull();
  });

  it('shows tags in the list view too', async () => {
    localStorage.setItem('layerloft.view', 'list');
    render(<App api={fakeApi()} />);
    await screen.findByText('cone.stl');
    const row = screen.getByText('cone.stl').closest('tr')!;
    expect(within(row).getByText('Calibration')).toBeTruthy();
    expect(within(row).getByText('Cosplay')).toBeTruthy();
  });
});

describe('tags on the model page', () => {
  it('adds a tag by name, then reloads the library', async () => {
    const api = fakeApi();
    render(<App api={api} />);
    await screen.findByText('plain.stl');
    goTo('#/model/3');

    fireEvent.change(await screen.findByLabelText('Add a tag'), { target: { value: ' Signs ' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add tag' }));

    await waitFor(() => expect(api.addModelTag).toHaveBeenCalledWith(3, 'Signs'));
    await waitFor(() => expect(api.listModels).toHaveBeenCalledTimes(2));
    expect((screen.getByLabelText('Add a tag') as HTMLInputElement).value).toBe('');
  });

  it('removes a tag with its x button', async () => {
    const api = fakeApi();
    render(<App api={api} />);
    await screen.findByText('cone.stl');
    goTo('#/model/1');

    fireEvent.click(await screen.findByRole('button', { name: 'Remove tag Cosplay' }));
    await waitFor(() => expect(api.removeModelTag).toHaveBeenCalledWith(1, 2));
  });

  it('offers the tags the model does not have yet while typing', async () => {
    render(<App api={fakeApi()} />);
    await screen.findByText('cone.stl');
    goTo('#/model/2');
    const input = await screen.findByLabelText('Add a tag');
    const list = document.getElementById(input.getAttribute('list')!)!;
    expect([...list.querySelectorAll('option')].map((option) => option.value)).toEqual(['Cosplay']);
  });

  it('shows the error and keeps what was typed when adding fails', async () => {
    const api = fakeApi({
      addModelTag: vi.fn().mockRejectedValue(new Error('a tag name is 1 to 40 characters')),
    });
    render(<App api={api} />);
    await screen.findByText('plain.stl');
    goTo('#/model/3');
    fireEvent.change(await screen.findByLabelText('Add a tag'), { target: { value: 'x' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add tag' }));
    // The preview may show its own alert (the test has no file server), so look for the tag message.
    const alert = await screen.findByText(/a tag name is 1 to 40 characters/);
    expect(alert.closest('[role="alert"]')).not.toBeNull();
    expect((screen.getByLabelText('Add a tag') as HTMLInputElement).value).toBe('x');
  });

  it('cannot change the tags of a sample, and has no tag section when it has none', async () => {
    const sample = model(-1, 'sample.stl', [], { source: 'sample' });
    render(<App api={fakeApi({ listSamples: vi.fn().mockResolvedValue([sample]) })} />);
    await screen.findByText('cone.stl');
    goTo('#/model/-1');
    await screen.findByRole('heading', { name: /sample\.stl/ });
    expect(screen.queryByLabelText('Add a tag')).toBeNull();
    expect(screen.queryByRole('heading', { name: 'Tags' })).toBeNull();
  });
});

describe('tags in settings', () => {
  async function openSettings(api: LibraryApi) {
    render(<App api={api} />);
    await screen.findByText('cone.stl');
    goTo('#/settings');
    return await screen.findByRole('list', { name: 'Tags' });
  }

  it('lists the tags with how many models have each', async () => {
    const list = await openSettings(fakeApi());
    expect(within(list).getByText('Calibration')).toBeTruthy();
    expect(within(list).getByText('2 models')).toBeTruthy();
    expect(within(list).getByText('1 model')).toBeTruthy();
  });

  it('makes a tag', async () => {
    const createTag = vi.fn().mockResolvedValue({ id: 3, name: 'Signs' });
    await openSettings(fakeApi({ createTag }));
    fireEvent.change(screen.getByLabelText('New tag name'), { target: { value: ' Signs ' } });
    fireEvent.click(screen.getByRole('button', { name: 'Make tag' }));
    await waitFor(() => expect(createTag).toHaveBeenCalledWith('Signs'));
  });

  it('renames a tag', async () => {
    const renameTag = vi.fn().mockResolvedValue({ id: 2, name: 'Costumes' });
    await openSettings(fakeApi({ renameTag }));
    fireEvent.click(screen.getByRole('button', { name: 'Rename Cosplay' }));
    // The cursor goes to the name field, with the old name selected.
    const field = screen.getByLabelText('New name for Cosplay') as HTMLInputElement;
    expect(document.activeElement).toBe(field);
    expect([field.selectionStart, field.selectionEnd]).toEqual([0, 'Cosplay'.length]);
    fireEvent.change(field, {
      target: { value: 'Costumes' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(renameTag).toHaveBeenCalledWith(2, 'Costumes'));
  });

  it('asks before deleting a tag, and says no model file is changed', async () => {
    const deleteTag = vi.fn().mockResolvedValue({ modelCount: 2 });
    await openSettings(fakeApi({ deleteTag }));
    fireEvent.click(screen.getByRole('button', { name: 'Delete Calibration' }));
    expect(deleteTag).not.toHaveBeenCalled();
    expect(screen.getByRole('alert').textContent).toContain('taken off its 2 models');
    expect(screen.getByRole('alert').textContent).toContain('files stay as they are');
    fireEvent.click(screen.getByRole('button', { name: 'Delete tag' }));
    await waitFor(() => expect(deleteTag).toHaveBeenCalledWith(1));
  });

  it('cancelling a delete does nothing', async () => {
    const deleteTag = vi.fn();
    await openSettings(fakeApi({ deleteTag }));
    fireEvent.click(screen.getByRole('button', { name: 'Delete Calibration' }));
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(deleteTag).not.toHaveBeenCalled();
    expect(screen.queryByRole('button', { name: 'Delete tag' })).toBeNull();
  });

  it('shows the server message when a name is taken', async () => {
    const createTag = vi.fn().mockRejectedValue(new Error('there is already a tag with this name'));
    await openSettings(fakeApi({ createTag }));
    fireEvent.change(screen.getByLabelText('New tag name'), { target: { value: 'cosplay' } });
    fireEvent.click(screen.getByRole('button', { name: 'Make tag' }));
    expect((await screen.findByRole('alert')).textContent).toContain('already a tag');
  });
});

describe('demo api', () => {
  it('cannot change tags', async () => {
    const api = createDemoApi();
    await expect(api.createTag('A')).rejects.toThrow(/demo/);
    await expect(api.renameTag(1, 'A')).rejects.toThrow(/demo/);
    await expect(api.deleteTag(1)).rejects.toThrow(/demo/);
    await expect(api.addModelTag(1, 'A')).rejects.toThrow(/demo/);
    await expect(api.removeModelTag(1, 1)).rejects.toThrow(/demo/);
  });
});
