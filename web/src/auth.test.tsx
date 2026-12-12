import type { AuthStatus, Model } from '@layerloft/shared';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from './App';
import type { LibraryApi } from './api';
import { createDemoApi } from './demoApi';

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
  tags: [{ id: 1, name: 'boats' }],
  hasNotes: true,
  files: [
    {
      id: 1,
      name: 'benchy.stl',
      path: '/models/benchy.stl',
      size: 4_200_000,
      mtimeMs: 1_700_000_000_000,
      hash: 'h1',
      parts: [],
    },
  ],
} as unknown as Model;

const folder = {
  id: 1,
  path: '/models',
  recursive: true,
  extensions: ['.stl'],
  autoScan: true,
  rescanMinutes: null,
  createdAt: '2026-12-01T10:00:00.000Z',
  modelCount: 1,
  missingCount: 0,
  watching: true,
  watchError: null,
  nextRescanAt: null,
};

const STATES: Record<string, AuthStatus> = {
  readOnly: { configured: true, signedIn: false, canChange: false, canSetUp: false },
  signedIn: { configured: true, signedIn: true, canChange: true, canSetUp: false },
  newLocal: { configured: false, signedIn: false, canChange: false, canSetUp: true },
  newRemote: { configured: false, signedIn: false, canChange: false, canSetUp: false },
};

function fakeApi(auth: AuthStatus, overrides: Partial<LibraryApi> = {}): LibraryApi {
  return {
    getAuth: vi.fn().mockResolvedValue(auth),
    setUpPassword: vi.fn().mockResolvedValue(STATES.signedIn),
    signIn: vi.fn().mockResolvedValue(STATES.signedIn),
    signOut: vi.fn().mockResolvedValue(STATES.readOnly),
    listModels: vi.fn().mockResolvedValue([benchy]),
    listSamples: vi.fn().mockResolvedValue([]),
    scan: vi.fn(),
    listFolders: vi.fn().mockResolvedValue([folder]),
    listNotes: vi.fn().mockResolvedValue([]),
    getNotes: vi.fn().mockResolvedValue('Print at 0.2 mm'),
    setNotes: vi.fn(),
    listTags: vi.fn().mockResolvedValue([{ id: 1, name: 'boats', modelCount: 1 }]),
    getSettings: vi.fn().mockResolvedValue({ thumbnailMaxMb: 50 }),
    subscribe: vi.fn().mockReturnValue(() => undefined),
    thumbnailUrl: () => '/thumb.png',
    partThumbnailUrl: () => '/thumb.png',
    fileUrl: () => '/file',
    partUrl: () => '/part',
    getFileInfo: vi.fn().mockResolvedValue({ info: null, pictures: [] }),
    getPartInfo: vi.fn().mockResolvedValue({ info: null, pictures: [] }),
    getGcodeInfo: vi.fn().mockResolvedValue({ info: null }),
    pictureUrl: () => '/picture',
    partPictureUrl: () => '/picture',
    ...overrides,
  } as unknown as LibraryApi;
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

describe('without the owner login', () => {
  it('shows the library, but no Scan now, and a way to sign in', async () => {
    render(<App api={fakeApi(STATES.readOnly!)} />);

    expect(await screen.findByText('benchy.stl')).toBeTruthy();
    expect(await screen.findByText('Read-only')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Sign in' }).getAttribute('href')).toBe('#/sign-in');
    expect(screen.queryByRole('button', { name: 'Scan now' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Sign out' })).toBeNull();
  });

  it('shows a model with its tags and notes, but nothing to change them', async () => {
    window.location.hash = '#/model/1';
    render(<App api={fakeApi(STATES.readOnly!)} />);

    expect(await screen.findByText('Print at 0.2 mm')).toBeTruthy();
    expect(screen.getByText('boats')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Edit notes' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Add notes' })).toBeNull();
    expect(screen.queryByRole('textbox')).toBeNull();
    expect(screen.queryByRole('button', { name: /remove tag|add tag/i })).toBeNull();
  });

  it('shows Settings, but no way to add, remove, or change anything', async () => {
    window.location.hash = '#/settings';
    render(<App api={fakeApi(STATES.readOnly!)} />);

    const folders = await screen.findByRole('list', { name: 'Watched folders' });
    expect(within(folders).getByText('/models')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Add folder' })).toBeNull();
    expect(screen.queryByRole('button', { name: /^Remove / })).toBeNull();
    expect(screen.queryByRole('button', { name: /^Options/ })).toBeNull();
    expect(
      (screen.getByRole('checkbox', { name: 'Auto-scan /models' }) as HTMLInputElement).disabled,
    ).toBe(true);
    const tags = await screen.findByRole('list', { name: 'Tags' });
    expect(within(tags).getByText('boats')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Make tag' })).toBeNull();
    expect(screen.queryByRole('button', { name: /^Rename / })).toBeNull();
    expect(screen.queryByRole('button', { name: /^Delete / })).toBeNull();
    const limit = await screen.findByRole('spinbutton', { name: /Draw thumbnails/ });
    expect((limit as HTMLInputElement).readOnly).toBe(true);
  });

  it('says only that it is read-only when no password is set and it is not the server computer', async () => {
    render(<App api={fakeApi(STATES.newRemote!)} />);

    expect(await screen.findByText('Read-only')).toBeTruthy();
    expect(screen.queryByRole('link', { name: 'Sign in' })).toBeNull();
    expect(screen.queryByRole('link', { name: 'Set a password' })).toBeNull();
    goTo('#/sign-in');
    expect(await screen.findByText(/computer that runs it to set the password/)).toBeTruthy();
  });
});

describe('signing in', () => {
  it('signs in with the password, and goes back to the library with the controls', async () => {
    const api = fakeApi(STATES.readOnly!);
    render(<App api={api} />);
    await screen.findByText('Read-only');

    fireEvent.click(screen.getByRole('link', { name: 'Sign in' }));
    goTo('#/sign-in');
    const button = await screen.findByRole('button', { name: 'Sign in' });
    expect((button as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(screen.getByLabelText('Password'), { target: { value: 'my password' } });
    fireEvent.click(button);

    await waitFor(() => expect(api.signIn).toHaveBeenCalledWith('my password'));
    expect(await screen.findByRole('button', { name: 'Scan now' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Sign out' })).toBeTruthy();
    expect(screen.queryByText('Read-only')).toBeNull();
    expect(window.location.hash).toBe('#/');
  });

  it('shows why a sign-in failed, and stays on the page', async () => {
    const signIn = vi.fn().mockRejectedValue(new Error('Wrong password.'));
    window.location.hash = '#/sign-in';
    render(<App api={fakeApi(STATES.readOnly!, { signIn })} />);

    fireEvent.change(await screen.findByLabelText('Password'), { target: { value: 'nope' } });
    fireEvent.click(screen.getByRole('button', { name: 'Sign in' }));

    expect((await screen.findByRole('alert')).textContent).toBe('Wrong password.');
    expect(window.location.hash).toBe('#/sign-in');
  });

  it('signs out, and the controls go away', async () => {
    const api = fakeApi(STATES.signedIn!);
    render(<App api={api} />);
    await screen.findByRole('button', { name: 'Scan now' });

    fireEvent.click(screen.getByRole('button', { name: 'Sign out' }));

    expect(await screen.findByText('Read-only')).toBeTruthy();
    expect(api.signOut).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('button', { name: 'Scan now' })).toBeNull();
  });
});

describe('setting the first password', () => {
  it('is the first page on the server computer, which is read-only until it is set', async () => {
    render(<App api={fakeApi(STATES.newLocal!)} />);

    expect(await screen.findByRole('button', { name: 'Set password' })).toBeTruthy();
    expect(window.location.hash).toBe('#/sign-in');
    expect(screen.queryByRole('button', { name: 'Scan now' })).toBeNull();
    expect(screen.getByText('Read-only')).toBeTruthy();
  });

  it('needs 8 characters and the same password twice, then signs in', async () => {
    const api = fakeApi(STATES.newLocal!);
    window.location.hash = '#/sign-in';
    render(<App api={api} />);
    const set = await screen.findByRole('button', { name: 'Set password' });
    const first = screen.getByLabelText('Password');
    const second = screen.getByLabelText('Password again');

    fireEvent.change(first, { target: { value: 'short' } });
    expect(screen.getByText('Use at least 8 characters.')).toBeTruthy();
    expect((set as HTMLButtonElement).disabled).toBe(true);

    fireEvent.change(first, { target: { value: 'long enough password' } });
    fireEvent.change(second, { target: { value: 'long enough passwor' } });
    expect(screen.getByText('The two passwords are not the same.')).toBeTruthy();
    expect((set as HTMLButtonElement).disabled).toBe(true);

    fireEvent.change(second, { target: { value: 'long enough password' } });
    expect((set as HTMLButtonElement).disabled).toBe(false);
    fireEvent.click(set);

    await waitFor(() => expect(api.setUpPassword).toHaveBeenCalledWith('long enough password'));
    expect(await screen.findByRole('button', { name: 'Sign out' })).toBeTruthy();
  });
});

describe('the demo', () => {
  it('has no login at all: everything can be tried', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({ ok: true, json: () => Promise.resolve({ samples: [] }) }),
    );
    render(<App api={createDemoApi('./data.json', 0)} />);

    expect(await screen.findByRole('button', { name: 'Scan now' })).toBeTruthy();
    for (const text of ['Read-only', 'Sign in', 'Set a password', 'Sign out']) {
      expect(screen.queryByText(text)).toBeNull();
    }
    vi.unstubAllGlobals();
  });
});
