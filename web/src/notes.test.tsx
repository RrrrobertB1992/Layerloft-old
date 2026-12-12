import type { Model } from '@layerloft/shared';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from './App';
import type { LibraryApi } from './api';
import { clearNoteDrafts } from './components/NotesEditor';
import { createDemoApi } from './demoApi';
import { NoteText, parseNote } from './notes/NoteText';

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

const withNote = model(1, 'cone.stl', { hasNotes: true });
const without = model(2, 'cube.stl');

function fakeApi(overrides: Partial<LibraryApi> = {}): LibraryApi {
  return {
    listModels: vi.fn().mockResolvedValue([withNote, without]),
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
    listNotes: vi.fn().mockResolvedValue([{ id: 1, notes: 'Prints at 0.12 mm' }]),
    getNotes: vi
      .fn()
      .mockImplementation(async (id: number) => (id === 1 ? 'Prints at 0.12 mm' : '')),
    setNotes: vi.fn().mockImplementation(async (_id: number, text: string) => text.trim()),
    listTags: vi.fn().mockResolvedValue([]),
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
  clearNoteDrafts();
  localStorage.clear();
  window.location.hash = '';
});
afterEach(() => cleanup());

describe('NoteText formatting', () => {
  it('splits a note into paragraphs and lists', () => {
    expect(parseNote('one\ntwo\n\n- a\n- b\n\n1. x\n2) y\n\nend')).toEqual([
      { kind: 'p', lines: ['one', 'two'] },
      { kind: 'ul', items: ['a', 'b'] },
      { kind: 'ol', items: ['x', 'y'] },
      { kind: 'p', lines: ['end'] },
    ]);
  });

  it('shows bold, italic, lists, and line breaks', () => {
    const { container } = render(
      <NoteText
        text={'**Settings** and *careful* and _slow_\nsecond line\n\n- 0.12 mm\n* white stripes'}
      />,
    );
    expect(container.querySelector('strong')?.textContent).toBe('Settings');
    expect([...container.querySelectorAll('em')].map((em) => em.textContent)).toEqual([
      'careful',
      'slow',
    ]);
    expect(container.querySelectorAll('br')).toHaveLength(1);
    expect([...container.querySelectorAll('li')].map((li) => li.textContent)).toEqual([
      '0.12 mm',
      'white stripes',
    ]);
  });

  it('leaves marks that do not pair up, and underscores inside words, as they are', () => {
    const { container } = render(<NoteText text="2 * 3 = 6, my_file_name.stl, a**b" />);
    expect(container.querySelector('em, strong')).toBeNull();
    expect(container.textContent).toBe('2 * 3 = 6, my_file_name.stl, a**b');
  });

  it('shows links, pictures, and HTML as plain text, never as elements', () => {
    const text =
      '[click](http://example.com) ![pic](http://example.com/a.png) <script>alert(1)</script> <b>x</b> http://example.com <img src=x onerror=alert(1)>';
    const { container } = render(<NoteText text={text} />);
    expect(container.querySelector('a, img, script, b')).toBeNull();
    expect(container.textContent).toBe(text);
  });
});

describe('notes on the model page', () => {
  async function openModel(api: LibraryApi, id: number) {
    render(<App api={api} />);
    await screen.findByText('cone.stl');
    goTo(`#/model/${id}`);
  }

  it('shows the saved note, and says when there is none', async () => {
    const api = fakeApi();
    await openModel(api, 1);
    expect(await screen.findByText('Prints at 0.12 mm')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Edit notes' })).toBeTruthy();

    goTo('#/model/2');
    expect(await screen.findByText('No notes yet.')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Add notes' })).toBeTruthy();
  });

  it('saves nothing until Save notes is pressed, then shows the note formatted', async () => {
    const api = fakeApi();
    await openModel(api, 2);
    fireEvent.click(await screen.findByRole('button', { name: 'Add notes' }));
    fireEvent.change(screen.getByLabelText('Notes'), { target: { value: 'Use **white**' } });
    expect(api.setNotes).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'Save notes' }));
    await waitFor(() => expect(api.setNotes).toHaveBeenCalledWith(2, 'Use **white**'));
    expect((await screen.findByText('white')).tagName).toBe('STRONG');
    // The library is loaded again, so the note icon is up to date.
    await waitFor(() => expect(api.listModels).toHaveBeenCalledTimes(2));
    expect(screen.queryByLabelText('Notes')).toBeNull();
  });

  it('counts the characters out of 1,000 and stops at 1,000', async () => {
    await openModel(fakeApi(), 2);
    fireEvent.click(await screen.findByRole('button', { name: 'Add notes' }));
    fireEvent.change(screen.getByLabelText('Notes'), { target: { value: 'abc' } });
    expect(screen.getByText(/3 of 1,000 characters/)).toBeTruthy();
    expect(screen.getByLabelText('Notes').getAttribute('maxlength')).toBe('1000');
  });

  it('closes without asking when nothing changed, and asks before throwing changes away', async () => {
    const api = fakeApi();
    await openModel(api, 1);
    fireEvent.click(await screen.findByRole('button', { name: 'Edit notes' }));
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByLabelText('Notes')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Edit notes' }));
    fireEvent.change(screen.getByLabelText('Notes'), { target: { value: 'changed' } });
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(screen.getByText('Discard your changes?')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Keep editing' }));
    expect((screen.getByLabelText('Notes') as HTMLTextAreaElement).value).toBe('changed');

    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    fireEvent.click(screen.getByRole('button', { name: 'Discard' }));
    expect(screen.getByText('Prints at 0.12 mm')).toBeTruthy();
    expect(api.setNotes).not.toHaveBeenCalled();
  });

  it('keeps unsaved changes when you leave the page and come back', async () => {
    const api = fakeApi();
    await openModel(api, 1);
    fireEvent.click(await screen.findByRole('button', { name: 'Edit notes' }));
    fireEvent.change(screen.getByLabelText('Notes'), { target: { value: 'half typed' } });

    goTo('#/');
    await screen.findAllByText('cube.stl');
    goTo('#/model/1');

    const box = (await screen.findByLabelText('Notes')) as HTMLTextAreaElement;
    expect(box.value).toBe('half typed');
    expect(screen.getByText('Your unsaved changes from earlier are back.')).toBeTruthy();
  });

  it('warns before the page is closed with unsaved changes, and only then', async () => {
    await openModel(fakeApi(), 1);
    fireEvent.click(await screen.findByRole('button', { name: 'Edit notes' }));
    const clean = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(clean);
    expect(clean.defaultPrevented).toBe(false);

    fireEvent.change(screen.getByLabelText('Notes'), { target: { value: 'changed' } });
    const dirty = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(dirty);
    expect(dirty.defaultPrevented).toBe(true);
  });

  it('shows the error and keeps what was typed when saving fails', async () => {
    const api = fakeApi({
      setNotes: vi.fn().mockRejectedValue(new Error('a note is at most 1000 characters')),
    });
    await openModel(api, 2);
    fireEvent.click(await screen.findByRole('button', { name: 'Add notes' }));
    fireEvent.change(screen.getByLabelText('Notes'), { target: { value: 'keep this' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save notes' }));
    await screen.findByText(/a note is at most 1000 characters/);
    expect((screen.getByLabelText('Notes') as HTMLTextAreaElement).value).toBe('keep this');
  });

  it('says so when the note cannot be loaded', async () => {
    const api = fakeApi({ getNotes: vi.fn().mockRejectedValue(new Error('server is down')) });
    await openModel(api, 1);
    await screen.findByText(/Couldn’t load your notes. server is down/);
  });

  it('has no notes box for a sample', async () => {
    const sample = model(-1, 'sample.stl', { source: 'sample' });
    render(<App api={fakeApi({ listSamples: vi.fn().mockResolvedValue([sample]) })} />);
    await screen.findByText('cone.stl');
    goTo('#/model/-1');
    await screen.findByRole('heading', { name: /sample\.stl/ });
    expect(screen.queryByRole('heading', { name: 'Notes' })).toBeNull();
  });
});

describe('note icon in the library', () => {
  it('shows a small icon on the cards of models with notes, and never the note', async () => {
    render(<App api={fakeApi()} />);
    await screen.findByText('cone.stl');
    const cone = screen.getByText('cone.stl').closest('li')!;
    const cube = screen.getByText('cube.stl').closest('li')!;
    expect(within(cone).getByRole('img', { name: 'Has notes' })).toBeTruthy();
    expect(within(cube).queryByRole('img', { name: 'Has notes' })).toBeNull();
    expect(document.body.innerHTML).not.toContain('Prints at 0.12 mm');
    expect(cone.querySelector('[title]')?.getAttribute('title') ?? '').not.toContain('Prints');
  });

  it('shows it in the list view too', async () => {
    localStorage.setItem('layerloft.view', 'list');
    render(<App api={fakeApi()} />);
    await screen.findByText('cone.stl');
    const cone = screen.getByText('cone.stl').closest('tr')!;
    const cube = screen.getByText('cube.stl').closest('tr')!;
    expect(within(cone).getByRole('img', { name: 'Has notes' })).toBeTruthy();
    expect(within(cube).queryByRole('img', { name: 'Has notes' })).toBeNull();
  });
});

describe('demo api', () => {
  it('keeps notes in memory, and gives them to the search and the cards', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        ok: true,
        json: () => Promise.resolve({ samples: [model(-1, 'sample.stl', { source: 'sample' })] }),
      }),
    );
    const api = createDemoApi();
    // The sample is in the demo's watched folder as model 1. The sample itself can't have notes.
    expect(await api.getNotes(1)).toBe('');
    expect(await api.listNotes()).toEqual([]);

    expect(await api.setNotes(1, '  Prints at 0.12 mm  ')).toBe('Prints at 0.12 mm');

    expect(await api.getNotes(1)).toBe('Prints at 0.12 mm');
    expect(await api.listNotes()).toEqual([{ id: 1, notes: 'Prints at 0.12 mm' }]);
    expect((await api.listModels())[0]?.hasNotes).toBe(true);
    expect(await createDemoApi().getNotes(1)).toBe('');

    await api.setNotes(1, '');
    expect((await api.listModels())[0]?.hasNotes).toBe(false);
    await expect(api.setNotes(1, 'x'.repeat(1001))).rejects.toThrow(/too long/);
    await expect(api.setNotes(-1, 'x')).rejects.toThrow(/not in the library/);
    vi.unstubAllGlobals();
  });
});
