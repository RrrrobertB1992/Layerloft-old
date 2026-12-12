import type { FolderSummary, UpdateFolderRequest, UpdateFolderResponse } from '@layerloft/shared';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from './App';
import type { LibraryApi } from './api';
import { FolderOptions } from './components/FolderOptions';

const DEFAULTS = ['.stl', '.3mf', '.obj', '.step', '.stp', '.zip', '.gcode'];

function folder(overrides: Partial<FolderSummary> = {}): FolderSummary {
  return {
    id: 1,
    path: '/models',
    recursive: true,
    extensions: DEFAULTS,
    autoScan: false,
    rescanMinutes: null,
    createdAt: '2026-12-01T10:00:00.000Z',
    modelCount: 10,
    missingCount: 0,
    watching: false,
    watchError: null,
    nextRescanAt: null,
    ...overrides,
  };
}

function response(
  changes: UpdateFolderRequest,
  removedModels: number,
  base = folder(),
): UpdateFolderResponse {
  return {
    ...base,
    ...(changes.dryRun === true ? {} : changes),
    removedModels,
  } as UpdateFolderResponse;
}

const box = (name: string) => screen.getByRole('checkbox', { name }) as HTMLInputElement;

afterEach(() => cleanup());

describe('FolderOptions', () => {
  function setup(removed: number, base = folder()) {
    const update = vi.fn((changes: UpdateFolderRequest) =>
      Promise.resolve(response(changes, removed, base)),
    );
    const onSaved = vi.fn();
    const onCancel = vi.fn();
    render(<FolderOptions folder={base} update={update} onSaved={onSaved} onCancel={onCancel} />);
    return { update, onSaved, onCancel };
  }

  it('shows the current options', () => {
    setup(0);

    expect(box('Include subfolders').checked).toBe(true);
    for (const type of ['STL', '3MF', 'OBJ', 'STEP', 'Zip', 'G-code']) {
      expect(box(type).checked).toBe(true);
    }
    expect(screen.getByRole('button', { name: 'Save options' }).hasAttribute('disabled')).toBe(
      true,
    );
  });

  it('offers the schedule choices, and saves the one picked', async () => {
    const { update } = setup(0);
    const select = screen.getByRole('combobox', {
      name: /Rescan on a schedule/,
    }) as HTMLSelectElement;

    expect(select.value).toBe('');
    expect([...select.options].map((option) => option.textContent)).toEqual([
      'Off',
      'every 15 minutes',
      'every hour',
      'every 6 hours',
      'every day',
    ]);
    fireEvent.change(select, { target: { value: '60' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save options' }));

    await waitFor(() => expect(update).toHaveBeenCalledTimes(2));
    expect(update.mock.calls[1]?.[0]).toMatchObject({ rescanMinutes: 60 });
  });

  it('turns the schedule off again with null', async () => {
    const { update } = setup(0, folder({ rescanMinutes: 360 }));
    const select = screen.getByRole('combobox', {
      name: /Rescan on a schedule/,
    }) as HTMLSelectElement;
    expect(select.value).toBe('360');

    fireEvent.change(select, { target: { value: '' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save options' }));

    await waitFor(() => expect(update).toHaveBeenCalledTimes(2));
    expect(update.mock.calls[1]?.[0]).toMatchObject({ rescanMinutes: null });
  });

  it('shows a type that is not in the list, so it is not lost', () => {
    const { update } = setup(0, folder({ extensions: ['.stl', '.dxf'] }));

    expect(box('.dxf').checked).toBe(true);
    expect(box('OBJ').checked).toBe(false);
    fireEvent.click(box('OBJ'));
    fireEvent.click(screen.getByRole('button', { name: 'Save options' }));
    return waitFor(() =>
      expect(update).toHaveBeenLastCalledWith({
        recursive: true,
        extensions: expect.arrayContaining(['.stl', '.dxf', '.obj']),
      }),
    );
  });

  it('saves right away when nothing would be removed', async () => {
    const { update, onSaved } = setup(0);
    fireEvent.click(box('G-code'));
    fireEvent.click(screen.getByRole('button', { name: 'Save options' }));

    await waitFor(() => expect(onSaved).toHaveBeenCalledWith(0));
    expect(update).toHaveBeenCalledTimes(2);
    expect(update.mock.calls[0]?.[0]).toMatchObject({ dryRun: true });
    expect(update.mock.calls[1]?.[0]).toEqual({
      recursive: true,
      extensions: DEFAULTS.filter((extension) => extension !== '.gcode'),
    });
  });

  it('turns STEP on and off as one choice of two extensions', async () => {
    const { update } = setup(0);
    fireEvent.click(box('STEP'));
    fireEvent.click(screen.getByRole('button', { name: 'Save options' }));
    await waitFor(() => expect(update).toHaveBeenCalledTimes(2));
    expect(update.mock.calls[1]?.[0].extensions).toEqual([
      '.stl',
      '.3mf',
      '.obj',
      '.zip',
      '.gcode',
    ]);
  });

  it('warns before removing models, and saves only after the confirmation', async () => {
    const { update, onSaved } = setup(3);
    fireEvent.click(box('Include subfolders'));
    fireEvent.click(screen.getByRole('button', { name: 'Save options' }));

    const warning = await screen.findByRole('alert');
    expect(warning.textContent).toContain('removes 3 models');
    expect(warning.textContent).toContain('Your files stay where they are');
    expect(update).toHaveBeenCalledTimes(1);
    expect(onSaved).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'Save and remove 3 models' }));
    await waitFor(() => expect(onSaved).toHaveBeenCalledWith(3));
    expect(update).toHaveBeenCalledTimes(2);
    expect(update.mock.calls[1]?.[0]).toMatchObject({ recursive: false });
    expect(update.mock.calls[1]?.[0].dryRun).toBeUndefined();
  });

  it('speaks of one model and its tags when only one would go', async () => {
    setup(1);
    fireEvent.click(box('Include subfolders'));
    fireEvent.click(screen.getByRole('button', { name: 'Save options' }));
    const warning = await screen.findByRole('alert');
    expect(warning.textContent).toBe(
      'This removes 1 model from Layerloft’s library, with its tags and notes. Your file stays where it is. If you turn the option back on, the file comes back as a new model.',
    );
    expect(screen.getByRole('button', { name: 'Save and remove 1 model' })).toBeTruthy();
  });

  it('asks again if the choices change after the warning', async () => {
    setup(1);
    fireEvent.click(box('Zip'));
    fireEvent.click(screen.getByRole('button', { name: 'Save options' }));
    await screen.findByText(/removes 1 model from/);

    fireEvent.click(box('STL'));

    expect(screen.queryByText(/removes 1 model from/)).toBeNull();
    expect(screen.getByRole('button', { name: 'Save options' })).toBeTruthy();
  });

  it('cannot be saved without any file type', () => {
    setup(0, folder({ extensions: ['.stl'] }));
    fireEvent.click(box('STL'));

    expect(screen.getByText('Pick at least one file type.')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Save options' }).hasAttribute('disabled')).toBe(
      true,
    );
  });

  it('says why saving failed', async () => {
    const update = vi.fn().mockRejectedValue(new Error('there is no watched folder'));
    render(
      <FolderOptions folder={folder()} update={update} onSaved={vi.fn()} onCancel={vi.fn()} />,
    );
    fireEvent.click(box('Include subfolders'));
    fireEvent.click(screen.getByRole('button', { name: 'Save options' }));

    expect((await screen.findByRole('alert')).textContent).toContain(
      'Couldn’t save the options. there is no watched folder',
    );
  });

  it('can be cancelled', () => {
    const { onCancel } = setup(0);
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(onCancel).toHaveBeenCalled();
  });
});

describe('folder options in Settings', () => {
  beforeEach(() => {
    localStorage.clear();
    window.location.hash = '#/settings';
  });

  function fakeApi(updateFolder: LibraryApi['updateFolder']): LibraryApi {
    return {
      listModels: vi.fn().mockResolvedValue([]),
      getAuth: () =>
        Promise.resolve({ configured: false, signedIn: false, canChange: true, canSetUp: true }),
      listSamples: vi.fn().mockResolvedValue([]),
      listTags: vi.fn().mockResolvedValue([]),
      listNotes: vi.fn().mockResolvedValue([]),
      listFolders: vi
        .fn()
        .mockResolvedValueOnce([folder()])
        .mockResolvedValue([folder({ recursive: false, modelCount: 7 })]),
      getSettings: vi.fn().mockResolvedValue({ thumbnailMaxMb: 50 }),
      subscribe: vi.fn().mockReturnValue(() => undefined),
      updateFolder,
    } as unknown as LibraryApi;
  }

  it('opens the options of a folder, saves them, and tells how many models were removed', async () => {
    const updateFolder = vi.fn((_id: number, changes: UpdateFolderRequest) =>
      Promise.resolve(response(changes, 3)),
    );
    render(<App api={fakeApi(updateFolder)} />);

    fireEvent.click(await screen.findByRole('button', { name: 'Options for /models' }));
    fireEvent.click(box('Include subfolders'));
    fireEvent.click(screen.getByRole('button', { name: 'Save options' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Save and remove 3 models' }));

    expect(await screen.findByText(/Options saved. 3 models removed from Layerloft/)).toBeTruthy();
    expect(updateFolder).toHaveBeenLastCalledWith(1, { recursive: false, extensions: DEFAULTS });
    expect(await screen.findByText(/This folder only · 7 models/)).toBeTruthy();
    expect(screen.queryByRole('form')).toBeNull();
  });

  it('closes the options with the Options button again', async () => {
    render(<App api={fakeApi(vi.fn())} />);
    const open = await screen.findByRole('button', { name: 'Options for /models' });
    fireEvent.click(open);
    expect(screen.getByRole('form', { name: 'Options for /models' })).toBeTruthy();
    act(() => open.click());
    expect(screen.queryByRole('form', { name: 'Options for /models' })).toBeNull();
  });
});
