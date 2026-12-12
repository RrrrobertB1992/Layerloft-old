import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from './App';
import { createDemoApi } from './demoApi';
import { demoSamples } from './demoSamples.testData';
import { createMemoryStorage, keepStorageInMemory } from './memoryStorage';

function goTo(hash: string) {
  act(() => {
    window.location.hash = hash;
    window.dispatchEvent(new HashChangeEvent('hashchange'));
  });
}

function modelId(name: string): number {
  const link = screen.getByRole('link', { name });
  return Number(link.getAttribute('href')!.replace('#/model/', ''));
}

beforeEach(() => {
  localStorage.clear();
  window.location.hash = '';
  vi.stubGlobal(
    'fetch',
    vi.fn((url: string) =>
      Promise.resolve(
        url.includes('demo-data')
          ? { ok: true, json: () => Promise.resolve({ samples: demoSamples() }) }
          : { ok: false, status: 404, json: () => Promise.resolve({}) },
      ),
    ),
  );
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('the demo', () => {
  it('looks like the real app: Scan now, the library, and the tag filter', async () => {
    render(<App api={createDemoApi()} />);
    await screen.findByRole('link', { name: 'traffic-cone.stl' });
    expect(screen.getByRole('button', { name: 'Scan now' })).toBeTruthy();
    const filter = screen.getByRole('group', { name: 'Filter by tag' });
    expect(within(filter).getByRole('button', { name: /^Untagged/ }).textContent).toContain('2');

    fireEvent.click(screen.getByRole('button', { name: 'Scan now' }));
    // The demo scan takes a moment, with a progress display, like a real one.
    expect(await screen.findByText(/Scan finished/)).toBeTruthy();
  });

  it('has the same Settings page as the real app', async () => {
    window.location.hash = '#/settings';
    render(<App api={createDemoApi()} />);
    const folders = await screen.findByRole('list', { name: 'Watched folders' });
    expect(within(folders).getByText('/home/demo/Models')).toBeTruthy();
    for (const heading of [
      'Watched folders',
      'Tags',
      'Sample models',
      'Search',
      'Thumbnails',
      '3D previews',
      'Project pictures',
    ]) {
      expect(screen.getByRole('heading', { name: heading })).toBeTruthy();
    }
    expect(screen.getByRole('button', { name: 'Add folder' })).toBeTruthy();
  });

  it('says that a higher thumbnail limit has nothing new to draw', async () => {
    window.location.hash = '#/settings';
    render(<App api={createDemoApi()} />);
    const limit = (await screen.findByLabelText(
      /Draw thumbnails for models up to/,
    )) as HTMLInputElement;
    fireEvent.change(limit, { target: { value: '200' } });
    fireEvent.blur(limit);
    expect(
      await screen.findByText(
        'Saved. No model was skipped for its size, so there is nothing new to draw.',
      ),
    ).toBeTruthy();
  });

  it('removes the folder, shows the samples, and adds the folder back by browsing', async () => {
    window.location.hash = '#/settings';
    render(<App api={createDemoApi()} />);
    await screen.findByText('/home/demo/Models');
    fireEvent.click(screen.getByRole('button', { name: 'Remove /home/demo/Models' }));
    fireEvent.click(screen.getByRole('button', { name: 'Remove folder' }));
    await screen.findByText(/8 models removed from Layerloft/);

    goTo('#/');
    await screen.findByText(/These are sample models/);

    goTo('#/settings');
    fireEvent.click(await screen.findByRole('button', { name: 'Add folder' }));
    const picker = await screen.findByRole('group', { name: 'Choose a folder' });
    fireEvent.click(await within(picker).findByRole('button', { name: 'Models' }));
    await waitFor(() =>
      expect((within(picker).getByLabelText('Folder path') as HTMLInputElement).value).toBe(
        '/home/demo/Models',
      ),
    );
    fireEvent.click(within(picker).getByRole('button', { name: 'Add folder' }));
    await screen.findByText(/Folder added/);
    goTo('#/');
    await screen.findByRole('link', { name: 'traffic-cone.stl' });
    expect(screen.queryByText(/These are sample models/)).toBeNull();
  });

  it('tags a model and writes a note, and the library follows', async () => {
    render(<App api={createDemoApi()} />);
    await screen.findByRole('link', { name: 'traffic-cone.stl' });
    goTo(`#/model/${modelId('traffic-cone.stl')}`);
    fireEvent.change(await screen.findByLabelText('Add a tag'), { target: { value: 'Shelf A' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add tag' }));
    await screen.findByRole('button', { name: 'Remove tag Shelf A' });
    fireEvent.click(screen.getByRole('button', { name: 'Add notes' }));
    fireEvent.change(screen.getByLabelText('Notes'), { target: { value: 'Needs a brim' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save notes' }));
    await screen.findByText('Needs a brim');

    goTo('#/');
    const card = (await screen.findByRole('link', { name: 'traffic-cone.stl' })).closest('li')!;
    expect(within(card).getByRole('img', { name: 'Has notes' })).toBeTruthy();
    expect(within(card).getByText('Shelf A')).toBeTruthy();
    fireEvent.change(screen.getByRole('searchbox', { name: 'Search models' }), {
      target: { value: 'brim' },
    });
    await waitFor(() =>
      expect(screen.queryByRole('link', { name: 'traffic-cone.obj' })).toBeNull(),
    );
    expect(screen.getByRole('link', { name: 'traffic-cone.stl' })).toBeTruthy();
  });

  it('starts over in a new page', async () => {
    const api = createDemoApi();
    await api.removeFolder(1);
    expect(await api.listModels()).toEqual([]);
    expect(await createDemoApi().listModels()).toHaveLength(8);
  });
});

describe('memory-only storage', () => {
  it('works like storage and forgets everything in a new page', () => {
    const storage = createMemoryStorage();
    storage.setItem('a', '1');
    expect(storage.getItem('a')).toBe('1');
    expect(storage.length).toBe(1);
    expect(storage.key(0)).toBe('a');
    storage.removeItem('a');
    expect(storage.getItem('a')).toBeNull();
    expect(createMemoryStorage().length).toBe(0);
  });

  it('takes the place of the browser storage', () => {
    const page = {} as Window;
    keepStorageInMemory(page);
    page.localStorage.setItem('layerloft.view', 'list');
    expect(page.localStorage.getItem('layerloft.view')).toBe('list');
    expect(page.sessionStorage.getItem('layerloft.view')).toBeNull();
  });
});
