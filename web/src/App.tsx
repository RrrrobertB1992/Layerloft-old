import {
  APP_NAME,
  type AuthStatus,
  type Model,
  type ScanProgress,
  type ScanSummary,
  type Tag,
  type TagSummary,
} from '@layerloft/shared';
import { useCallback, useEffect, useState } from 'react';
import type { LibraryApi } from './api';
import { EmptyState, type EmptyKind } from './components/EmptyState';
import { SettingsPage } from './components/SettingsPage';
import { SignInPage } from './components/SignInPage';
import { ModelGrid } from './components/ModelGrid';
import { ModelPage, type TagEditing } from './components/ModelPage';
import type { NotesEditing } from './components/NotesEditor';
import { ModelTable } from './components/ModelTable';
import { SearchBox } from './components/SearchBox';
import {
  loadSearchMode,
  matchesSearch,
  saveSearchMode,
  searchWords,
  zipReasons,
  type SearchMode,
} from './search';
import { SortControl } from './components/SortControl';
import { loadSort, saveSort, sortModels, type Sort } from './sort';
import { TagFilter } from './components/TagFilter';
import { ThumbnailSizeSlider } from './components/ThumbnailSizeSlider';
import { ScanProgressNote } from './components/ScanProgressNote';
import { summarizeScan } from './format';
import { loadGridSize, saveGridSize, type SizeId } from './thumbnailSizes';
import { findDuplicates, groupCopies } from './duplicates';

type Filter = 'all' | 'present' | 'missing' | 'duplicates';
type View = 'grid' | 'list';

const VIEW_STORAGE_KEY = 'layerloft.view';
const SAMPLES_STORAGE_KEY = 'layerloft.showSamples';

function readStoredView(): View {
  try {
    return localStorage.getItem(VIEW_STORAGE_KEY) === 'list' ? 'list' : 'grid';
  } catch {
    // Storage can be unavailable (private browsing, blocked cookies).
    return 'grid';
  }
}

function storeView(view: View): void {
  try {
    localStorage.setItem(VIEW_STORAGE_KEY, view);
  } catch {
    // Not being able to remember the choice is fine.
  }
}

function readStoredShowSamples(): boolean {
  try {
    return localStorage.getItem(SAMPLES_STORAGE_KEY) === 'true';
  } catch {
    return false;
  }
}

function storeShowSamples(show: boolean): void {
  try {
    localStorage.setItem(SAMPLES_STORAGE_KEY, String(show));
  } catch {
    // Not being able to remember the choice is fine.
  }
}

const SETTINGS_HASH = '#/settings';
const SIGN_IN_HASH = '#/sign-in';

type Route =
  | { page: 'library'; query: string; filter: Filter }
  | { page: 'settings' }
  | { page: 'sign-in' }
  | { page: 'model'; id: number };

/** The tabs that are kept in the address as `show=`. All is the default and is left out. */
function isShownFilter(value: string | null): value is Exclude<Filter, 'all'> {
  return value === 'present' || value === 'missing' || value === 'duplicates';
}

/** The address of the library with this search and tab, like `#/?q=cone&show=duplicates`. */
function libraryHash(query: string, filter: Filter): string {
  const params = new URLSearchParams();
  if (query !== '') params.set('q', query);
  if (filter !== 'all') params.set('show', filter);
  const text = params.toString();
  return text === '' ? '#/' : `#/?${text}`;
}

const MODEL_ROUTE = /^#\/model\/(-?\d+)$/;

/** Where the address in the browser points. Anything unknown is the library. */
function readRoute(): Route {
  const hash = window.location.hash;
  if (hash === SETTINGS_HASH) {
    return { page: 'settings' };
  }
  if (hash === SIGN_IN_HASH) {
    return { page: 'sign-in' };
  }
  const match = MODEL_ROUTE.exec(hash);
  if (match?.[1] !== undefined) {
    return { page: 'model', id: Number(match[1]) };
  }
  // The search and the tab are kept in the address, like `#/?q=cone&show=duplicates`, so Back
  // returns to them and a bookmark or a new tab opens them.
  const params = new URLSearchParams(hash.startsWith('#/?') ? hash.slice(3) : '');
  const show = params.get('show');
  return {
    page: 'library',
    query: params.get('q') ?? '',
    filter: isShownFilter(show) ? show : 'all',
  };
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function App({ api }: { api: LibraryApi }) {
  const [models, setModels] = useState<Model[] | null>(null);
  const [samples, setSamples] = useState<Model[]>([]);
  const [tagList, setTagList] = useState<TagSummary[]>([]);
  const [selectedTags, setSelectedTags] = useState<number[]>([]);
  const [untaggedOnly, setUntaggedOnly] = useState(false);
  const [showSamples, setShowSamples] = useState(readStoredShowSamples);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [view, setView] = useState<View>(readStoredView);
  const [gridSize, setGridSize] = useState<SizeId>(loadGridSize);
  const [sort, setSort] = useState<Sort>(loadSort);
  const [scanning, setScanning] = useState(false);
  // Where a scan is, from the server. It also covers scans that started by themselves.
  const [scanProgress, setScanProgress] = useState<ScanProgress | null>(null);
  const [lastScan, setLastScan] = useState<ScanSummary | null>(null);
  const [scanError, setScanError] = useState<string | null>(null);
  const [route, setRoute] = useState(readRoute);
  const [changeCount, setChangeCount] = useState(0);
  const [searchMode, setSearchMode] = useState<SearchMode>(loadSearchMode);
  const [notes, setNotesIndex] = useState<Map<number, string>>(new Map());
  // Who is looking. Anyone can look. Changing things needs the owner's login. Until this is
  // known, the page behaves as if changes are allowed, and the server refuses them if not.
  const [auth, setAuth] = useState<AuthStatus | null>(null);
  const canChange = auth?.canChange ?? true;

  useEffect(() => {
    let current = true;
    api.getAuth().then(
      (status) => {
        if (!current) return;
        setAuth(status);
        // Like a first run of Manyfold: with no password yet, start by setting one.
        if (!status.configured && status.canSetUp) {
          window.location.hash = SIGN_IN_HASH;
        }
      },
      () => undefined,
    );
    return () => {
      current = false;
    };
  }, [api]);

  async function signIn(password: string) {
    setAuth(await api.signIn(password));
  }

  async function setUpPassword(password: string) {
    setAuth(await api.setUpPassword(password));
  }

  async function signOut() {
    setAuth(await api.signOut());
  }

  // The last address of the library, with its search and tab, so the Library links go back to it.
  // Kept up to date while the library shows, during the render, so no second render is needed.
  const [libraryAddress, setLibraryAddress] = useState('#/');
  const shownLibrary = route.page === 'library' ? libraryHash(route.query, route.filter) : null;
  if (shownLibrary !== null && shownLibrary !== libraryAddress) {
    setLibraryAddress(shownLibrary);
  }

  useEffect(() => {
    const onHashChange = () => setRoute(readRoute());
    window.addEventListener('hashchange', onHashChange);
    return () => window.removeEventListener('hashchange', onHashChange);
  }, []);

  const refresh = useCallback(async () => {
    try {
      // The samples are a bonus. If they can't be loaded, the library still works.
      const [list, sampleList, tags] = await Promise.all([
        api.listModels(),
        api.listSamples().catch((): Model[] => []),
        api.listTags().catch((): TagSummary[] => []),
      ]);
      setModels(list);
      setSamples(sampleList);
      setTagList(tags);
      setLoadError(null);
    } catch (error) {
      setLoadError(errorMessage(error));
    }
  }, [api]);

  useEffect(() => {
    let cancelled = false;
    Promise.all([
      api.listModels(),
      api.listSamples().catch((): Model[] => []),
      api.listTags().catch((): TagSummary[] => []),
    ]).then(
      ([list, sampleList, tags]) => {
        if (!cancelled) {
          setModels(list);
          setSamples(sampleList);
          setTagList(tags);
          setLoadError(null);
        }
      },
      (error: unknown) => {
        if (!cancelled) setLoadError(errorMessage(error));
      },
    );
    return () => {
      cancelled = true;
    };
  }, [api]);

  // The server tells us when an automatic scan or a folder change updated the
  // library, so the page stays current without a reload.
  useEffect(() => {
    return api.subscribe(
      () => {
        setChangeCount((count) => count + 1);
        void refresh();
      },
      (event) => setScanProgress(event.scanning ? event.progress : null),
    );
  }, [api, refresh]);

  function retry() {
    setLoadError(null);
    void refresh();
  }

  async function runScan() {
    setScanning(true);
    setScanError(null);
    setLastScan(null);
    try {
      setLastScan(await api.scan());
      await refresh();
    } catch (error) {
      setScanError(errorMessage(error));
    } finally {
      setScanning(false);
    }
  }

  function chooseShowSamples(show: boolean) {
    setShowSamples(show);
    storeShowSamples(show);
  }

  function chooseView(next: View) {
    setView(next);
    storeView(next);
  }

  const inSettings = route.page === 'settings';
  const query = route.page === 'library' ? route.query : '';
  const filter = route.page === 'library' ? route.filter : 'all';
  const words = searchWords(query);
  const searching = words.length > 0;

  // The notes are only fetched once you search, and again when the library changes.
  useEffect(() => {
    if (!searching) {
      return;
    }
    let cancelled = false;
    api.listNotes().then(
      (entries) => {
        if (!cancelled) {
          setNotesIndex(new Map(entries.map((entry) => [entry.id, entry.notes])));
        }
      },
      () => {
        // Without the notes, the search still covers names and tags.
      },
    );
    return () => {
      cancelled = true;
    };
  }, [api, searching, models]);

  function chooseSearchMode(mode: SearchMode) {
    setSearchMode(mode);
    saveSearchMode(mode);
  }

  function changeQuery(next: string) {
    // Replaces the address, so typing does not fill the Back button with steps.
    window.history.replaceState(null, '', libraryHash(next, filter));
    setRoute(readRoute());
  }

  function changeFilter(next: Filter) {
    // Like the search, a tab replaces the address instead of adding a step to Back.
    window.history.replaceState(null, '', libraryHash(query, next));
    setRoute(readRoute());
  }

  // Samples show while the library is empty, so there is something to look at.
  // Once the library has models they hide, unless you switch them back on.
  const samplesShown =
    models !== null && samples.length > 0 && (models.length === 0 || showSamples);
  const all = models === null ? null : samplesShown ? [...models, ...samples] : models;
  const onlySamples = samplesShown && models !== null && models.length === 0;

  const presentCount = all?.filter((model) => model.status === 'present').length ?? 0;
  const missingCount = all?.filter((model) => model.status === 'missing').length ?? 0;
  // Tags that were deleted drop out of the filter by themselves.
  const activeTags = selectedTags.filter((id) => tagList.some((tag) => tag.id === id));
  // Models that hold an identical file. Only your own models are compared, not the samples.
  const duplicates = findDuplicates(models ?? []);
  const byStatus =
    all === null
      ? []
      : filter === 'all'
        ? all
        : filter === 'duplicates'
          ? all.filter((m) => duplicates.has(m.id))
          : all.filter((m) => m.status === filter);
  // Samples can't be tagged, so they are never counted as untagged.
  const isUntagged = (model: Model) => model.source !== 'sample' && model.tags.length === 0;
  const untaggedCount = (models ?? []).filter(isUntagged).length;
  // With a tag selected, a model must have every selected tag. Untagged is its own choice.
  const byTags = untaggedOnly
    ? byStatus.filter(isUntagged)
    : activeTags.length === 0
      ? byStatus
      : byStatus.filter((model) => activeTags.every((id) => model.tags.some((t) => t.id === id)));
  const matching = searching
    ? byTags.filter((model) => matchesSearch(model, words, notes.get(model.id), searchMode))
    : byTags;
  const sorted = sortModels(matching, sort);
  // In Duplicates, the copies of a model come together, so they can be compared.
  const visible = filter === 'duplicates' ? groupCopies(sorted, duplicates) : sorted;
  // Which files inside zips made a model match, for the models that matched only that way.
  const reasons = new Map<number, string[]>();
  if (searching && searchMode === 'reason') {
    for (const model of visible) {
      const names = zipReasons(model, words, notes.get(model.id));
      if (names.length > 0) {
        reasons.set(model.id, names);
      }
    }
  }
  const usedTags = tagList.filter((tag) => tag.modelCount > 0 || activeTags.includes(tag.id));

  let emptyKind: EmptyKind | null = null;
  if (all !== null && visible.length === 0) {
    emptyKind =
      all.length === 0
        ? 'library'
        : searching
          ? 'no-search-match'
          : untaggedOnly
            ? 'no-untagged'
            : activeTags.length > 0
              ? 'no-tag-match'
              : filter === 'missing'
                ? 'no-missing'
                : filter === 'duplicates'
                  ? 'no-duplicates'
                  : 'no-present';
  }

  function toggleTag(id: number) {
    setUntaggedOnly(false);
    setSelectedTags((current) =>
      current.includes(id) ? current.filter((entry) => entry !== id) : [...current, id],
    );
  }

  async function changeModelTags(change: () => Promise<Tag[]>) {
    await change();
    await refresh();
  }

  function notesEditingFor(model: Model | undefined): NotesEditing | undefined {
    // Samples are not stored in the library, so they can't have notes.
    if (model === undefined || model.source === 'sample') {
      return undefined;
    }
    return {
      readOnly: !canChange,
      load: () => api.getNotes(model.id),
      save: async (text) => {
        const stored = await api.setNotes(model.id, text);
        // So the note icon on the cards is right.
        await refresh();
        return stored;
      },
    };
  }

  function tagEditingFor(model: Model | undefined): TagEditing | undefined {
    // Samples are not stored in the library, so they can't be tagged. Without the owner's
    // login the tags are only shown.
    if (model === undefined || model.source === 'sample' || !canChange) {
      return undefined;
    }
    return {
      known: tagList,
      onAdd: (name) => changeModelTags(() => api.addModelTag(model.id, name)),
      onRemove: (tag) => changeModelTags(() => api.removeModelTag(model.id, tag.id)),
    };
  }

  const tabs: { filter: Filter; label: string; count: number }[] = [
    { filter: 'all', label: 'All', count: all?.length ?? 0 },
    { filter: 'present', label: 'Present', count: presentCount },
    { filter: 'missing', label: 'Missing', count: missingCount },
    { filter: 'duplicates', label: 'Duplicates', count: duplicates.size },
  ];

  return (
    <div className="app">
      <header className="header">
        <h1>{APP_NAME}</h1>
        <div className="header-actions">
          {scanProgress !== null && <ScanProgressNote progress={scanProgress} />}
          {scanProgress === null && lastScan !== null && (
            <span className="scan-note" role="status">
              Scan finished: {summarizeScan(lastScan)}
            </span>
          )}
          {canChange && (
            <button
              type="button"
              onClick={() => void runScan()}
              disabled={scanning || scanProgress !== null}
            >
              {scanning || scanProgress !== null ? 'Scanning…' : 'Scan now'}
            </button>
          )}
          {auth !== null && auth.configured && !auth.signedIn && (
            <>
              <span className="read-only-note">Read-only</span>
              {route.page !== 'sign-in' && (
                <a className="button-link" href={SIGN_IN_HASH}>
                  Sign in
                </a>
              )}
            </>
          )}
          {auth !== null && !auth.configured && !auth.canChange && (
            <span className="read-only-note">Read-only</span>
          )}
          {auth !== null && !auth.configured && auth.canSetUp && route.page !== 'sign-in' && (
            <a className="button-link" href={SIGN_IN_HASH}>
              Set a password
            </a>
          )}
          {auth !== null && auth.signedIn && (
            <button type="button" onClick={() => void signOut()}>
              Sign out
            </button>
          )}
          {inSettings || route.page === 'sign-in' ? (
            <a className="button-link" href={libraryAddress}>
              Library
            </a>
          ) : (
            <a className="button-link" href={SETTINGS_HASH}>
              Settings
            </a>
          )}
        </div>
      </header>

      {scanError !== null && (
        <div className="notice notice-error" role="alert">
          <p>Couldn’t scan your folders. {scanError}</p>
        </div>
      )}

      {lastScan !== null && lastScan.errors.length > 0 && (
        <div className="notice notice-warning" role="alert">
          <p>Some problems came up during the scan:</p>
          <ul>
            {lastScan.errors.map((message) => (
              <li key={message}>{message}</li>
            ))}
          </ul>
        </div>
      )}

      {!inSettings && loadError !== null && (
        <div className="notice notice-error" role="alert">
          <p>
            Couldn’t load your models. Make sure the Layerloft server is running, then try again.
          </p>
          <p className="notice-detail">{loadError}</p>
          <button type="button" onClick={retry}>
            Try again
          </button>
        </div>
      )}

      {!inSettings && models === null && loadError === null && (
        <p className="loading" role="status">
          Loading your library…
        </p>
      )}

      {route.page === 'sign-in' && auth !== null && (
        <SignInPage
          auth={auth}
          onSignIn={signIn}
          onSetUp={setUpPassword}
          onDone={() => {
            window.location.hash = libraryAddress;
          }}
        />
      )}

      {inSettings && (
        <SettingsPage
          api={api}
          hasSamples={samples.length > 0}
          showSamples={showSamples}
          onShowSamplesChange={chooseShowSamples}
          searchMode={searchMode}
          onSearchModeChange={chooseSearchMode}
          onLibraryChanged={() => void refresh()}
          changeCount={changeCount}
          scanRunning={scanning || scanProgress !== null}
          readOnly={!canChange}
        />
      )}

      {route.page === 'model' && models !== null && (
        <ModelPage
          model={[...models, ...samples].find((candidate) => candidate.id === route.id)}
          tagEditing={tagEditingFor(
            [...models, ...samples].find((candidate) => candidate.id === route.id),
          )}
          notesEditing={notesEditingFor(
            [...models, ...samples].find((candidate) => candidate.id === route.id),
          )}
          fileUrl={api.fileUrl}
          partUrl={api.partUrl}
          thumbnailUrl={api.thumbnailUrl}
          partThumbnailUrl={api.partThumbnailUrl}
          loadFileInfo={api.getFileInfo}
          pictureUrl={api.pictureUrl}
          loadPartInfo={api.getPartInfo}
          loadGcodeInfo={api.getGcodeInfo}
          partPictureUrl={api.partPictureUrl}
          copies={duplicates.get(route.id)}
          retryKey={changeCount}
          libraryHref={libraryAddress}
        />
      )}

      {route.page === 'library' && models !== null && (
        <>
          <div className="toolbar">
            <div className="segmented" role="group" aria-label="Filter models">
              {tabs.map((tab) => (
                <button
                  key={tab.filter}
                  type="button"
                  aria-pressed={filter === tab.filter}
                  onClick={() => changeFilter(tab.filter)}
                >
                  {tab.label} <span className="count">{tab.count}</span>
                </button>
              ))}
            </div>
            <div className="segmented" role="group" aria-label="View">
              <button
                type="button"
                aria-pressed={view === 'grid'}
                onClick={() => chooseView('grid')}
              >
                Grid
              </button>
              <button
                type="button"
                aria-pressed={view === 'list'}
                onClick={() => chooseView('list')}
              >
                List
              </button>
            </div>
            <SortControl
              sort={sort}
              onChange={(next) => {
                setSort(next);
                saveSort(next);
              }}
            />
            {view === 'grid' && (
              <ThumbnailSizeSlider
                size={gridSize}
                onChange={(next) => {
                  setGridSize(next);
                  saveGridSize(next);
                }}
              />
            )}
          </div>

          <SearchBox
            query={query}
            onChange={changeQuery}
            shown={visible.length}
            total={all?.length ?? 0}
          />

          {(usedTags.length > 0 || untaggedOnly) && (
            <TagFilter
              tags={usedTags}
              selected={untaggedOnly ? [] : activeTags}
              untaggedCount={untaggedCount}
              untaggedSelected={untaggedOnly}
              onToggle={toggleTag}
              onToggleUntagged={() => {
                setSelectedTags([]);
                setUntaggedOnly((current) => !current);
              }}
              onClear={() => {
                setSelectedTags([]);
                setUntaggedOnly(false);
              }}
            />
          )}

          {onlySamples && (
            <p className="notice notice-info">
              These are sample models. Add a watched folder in Settings and scan, and your own
              models will appear here instead.
            </p>
          )}

          {emptyKind !== null ? (
            <EmptyState kind={emptyKind} onClearSearch={() => changeQuery('')} />
          ) : view === 'grid' ? (
            <ModelGrid
              models={visible}
              thumbnailUrl={api.thumbnailUrl}
              retryKey={changeCount}
              size={gridSize}
              reasons={reasons}
            />
          ) : (
            <ModelTable models={visible} reasons={reasons} />
          )}
        </>
      )}
    </div>
  );
}
