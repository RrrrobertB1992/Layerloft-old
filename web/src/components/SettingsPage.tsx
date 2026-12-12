import type { Folder, FolderSummary } from '@layerloft/shared';
import { useCallback, useEffect, useState } from 'react';
import type { LibraryApi } from '../api';
import { describeRescan, describeRescanEvery } from '../format';
import { FolderOptions } from './FolderOptions';
import { FolderPicker } from './FolderPicker';
import type { SearchMode } from '../search';
import { PictureSettings } from './PictureSettings';
import { PreviewSettings } from './PreviewSettings';
import { SearchSettings } from './SearchSettings';
import { TagSettings } from './TagSettings';
import { ThumbnailSettings } from './ThumbnailSettings';

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function plural(count: number, word: string): string {
  return `${count} ${word}${count === 1 ? '' : 's'}`;
}

function describeFolder(folder: FolderSummary): string {
  const parts = [folder.recursive ? 'Includes subfolders' : 'This folder only'];
  parts.push(plural(folder.modelCount, 'model'));
  if (folder.missingCount > 0) {
    parts.push(`${folder.missingCount} missing`);
  }
  return parts.join(' · ');
}

function describeWatching(folder: FolderSummary): { text: string; kind: 'on' | 'off' | 'error' } {
  if (!folder.autoScan) {
    return { text: 'Updates when you select Scan now', kind: 'off' };
  }
  if (folder.watching) {
    return { text: 'Watching for changes', kind: 'on' };
  }
  if (folder.watchError !== null) {
    return { text: `Can’t watch this folder. ${folder.watchError}`, kind: 'error' };
  }
  return { text: 'Auto-scan is on', kind: 'on' };
}

export function SettingsPage({
  api,
  hasSamples,
  showSamples,
  onShowSamplesChange,
  searchMode,
  onSearchModeChange,
  onLibraryChanged,
  changeCount,
  scanRunning,
  readOnly = false,
}: {
  api: LibraryApi;
  /** Whether Layerloft has sample models to show. */
  hasSamples: boolean;
  showSamples: boolean;
  onShowSamplesChange: (show: boolean) => void;
  searchMode: SearchMode;
  onSearchModeChange: (mode: SearchMode) => void;
  /** Called after a folder is added or removed, so the library can reload. */
  onLibraryChanged: () => void;
  /** Goes up whenever the server says something changed, so the list reloads. */
  changeCount: number;
  /** True while a scan runs. When it ends, the next scheduled scan times are read again. */
  scanRunning: boolean;
  /** Show everything but no way to change the library's folders, tags, or the thumbnail limit. */
  readOnly?: boolean;
}) {
  const [folders, setFolders] = useState<FolderSummary[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [picking, setPicking] = useState(false);
  const [confirmingId, setConfirmingId] = useState<number | null>(null);
  const [optionsId, setOptionsId] = useState<number | null>(null);
  const [removeError, setRemoveError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);

  const load = useCallback(async (): Promise<FolderSummary[] | null> => {
    try {
      const list = await api.listFolders();
      setFolders(list);
      setLoadError(null);
      return list;
    } catch (error) {
      setLoadError(errorMessage(error));
      return null;
    }
  }, [api]);

  useEffect(() => {
    let cancelled = false;
    api.listFolders().then(
      (list) => {
        if (!cancelled) {
          setFolders(list);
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
  }, [api, changeCount, scanRunning]);

  async function folderAdded(folder: Folder) {
    setPicking(false);
    setNote(
      folder.autoScan
        ? 'Folder added. Its models will appear in a moment.'
        : 'Folder added. Select Scan now to find its models.',
    );
    await load();
    onLibraryChanged();
  }

  async function changeAutoScan(folder: FolderSummary, autoScan: boolean) {
    setRemoveError(null);
    try {
      await api.setFolderAutoScan(folder.id, autoScan);
      await load();
    } catch (error) {
      setRemoveError(`Couldn’t change auto-scan for this folder. ${errorMessage(error)}`);
    }
  }

  async function optionsSaved(removedModels: number, folderId: number) {
    setOptionsId(null);
    const list = await load();
    const rescanMinutes = list?.find((folder) => folder.id === folderId)?.rescanMinutes ?? null;
    setNote(
      removedModels > 0
        ? `Options saved. ${plural(removedModels, 'model')} removed from Layerloft. No files were deleted.`
        : rescanMinutes === null
          ? 'Options saved. Select Scan now to pick up new files.'
          : `Options saved. Layerloft rescans ${describeRescanEvery(rescanMinutes)}. Select Scan now to pick up new files sooner.`,
    );
    onLibraryChanged();
  }

  async function remove(folder: FolderSummary) {
    setRemoveError(null);
    try {
      const { removedModels } = await api.removeFolder(folder.id);
      setConfirmingId(null);
      setNote(
        `Folder removed. ${plural(removedModels, 'model')} removed from Layerloft. No files were deleted.`,
      );
      await load();
      onLibraryChanged();
    } catch (error) {
      setRemoveError(`Couldn’t remove this folder. ${errorMessage(error)}`);
    }
  }

  return (
    <section className="settings" aria-labelledby="settings-title">
      <h2 id="settings-title">Settings</h2>

      <h3>Watched folders</h3>
      <p className="settings-help">
        Layerloft scans these folders for models. Your files are only read, never changed.
      </p>

      {note !== null && (
        <p className="notice notice-info" role="status">
          {note}
        </p>
      )}

      {loadError !== null && (
        <div className="notice notice-error" role="alert">
          <p>Couldn’t load your watched folders. {loadError}</p>
          <button type="button" onClick={() => void load()}>
            Try again
          </button>
        </div>
      )}

      {removeError !== null && (
        <p className="notice notice-error" role="alert">
          {removeError}
        </p>
      )}

      {folders !== null && (
        <ul className="folder-list" aria-label="Watched folders">
          {folders.length === 0 && (
            <li className="folder-empty">No watched folders yet. Add one to start your library.</li>
          )}
          {folders.map((folder) => (
            <li key={folder.id} className="folder-row">
              <div className="folder-info">
                <p className="folder-path">{folder.path}</p>
                <p className="folder-meta">{describeFolder(folder)}</p>
                <p className={`folder-status folder-status-${describeWatching(folder).kind}`}>
                  {describeWatching(folder).text}
                </p>
                {folder.rescanMinutes !== null && (
                  <p className="folder-status folder-status-on">
                    {describeRescan(folder.rescanMinutes, folder.nextRescanAt)}
                  </p>
                )}
                {confirmingId === folder.id && (
                  <p className="folder-confirm" role="alert">
                    Remove this folder? Its {plural(folder.modelCount, 'model')} will be removed
                    from Layerloft’s library. Your files stay where they are.
                  </p>
                )}
              </div>
              <label className="switch">
                <input
                  type="checkbox"
                  checked={folder.autoScan}
                  disabled={readOnly}
                  onChange={(event) => void changeAutoScan(folder, event.target.checked)}
                  aria-label={`Auto-scan ${folder.path}`}
                />
                Auto-scan
              </label>
              {readOnly ? null : confirmingId === folder.id ? (
                <div className="folder-actions">
                  <button type="button" onClick={() => setConfirmingId(null)}>
                    Cancel
                  </button>
                  <button type="button" className="danger" onClick={() => void remove(folder)}>
                    Remove folder
                  </button>
                </div>
              ) : (
                <div className="folder-actions">
                  <button
                    type="button"
                    aria-expanded={optionsId === folder.id}
                    onClick={() => {
                      setOptionsId(optionsId === folder.id ? null : folder.id);
                      setNote(null);
                    }}
                    aria-label={`Options for ${folder.path}`}
                  >
                    Options
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setConfirmingId(folder.id);
                      setRemoveError(null);
                      setNote(null);
                    }}
                    aria-label={`Remove ${folder.path}`}
                  >
                    Remove
                  </button>
                </div>
              )}
              {optionsId === folder.id && (
                <FolderOptions
                  folder={folder}
                  update={(changes) => api.updateFolder(folder.id, changes)}
                  onSaved={(removed) => void optionsSaved(removed, folder.id)}
                  onCancel={() => setOptionsId(null)}
                />
              )}
            </li>
          ))}
        </ul>
      )}

      {!picking && !readOnly && (
        <button
          type="button"
          className="add-folder"
          onClick={() => {
            setPicking(true);
            setNote(null);
          }}
        >
          Add folder
        </button>
      )}
      {picking && (
        <FolderPicker
          api={api}
          onAdded={(folder) => void folderAdded(folder)}
          onCancel={() => setPicking(false)}
        />
      )}

      <TagSettings
        api={api}
        changeCount={changeCount}
        onChanged={onLibraryChanged}
        readOnly={readOnly}
      />

      {hasSamples && (
        <>
          <h3>Sample models</h3>
          <label className="switch">
            <input
              type="checkbox"
              checked={showSamples}
              onChange={(event) => onShowSamplesChange(event.target.checked)}
            />
            Show samples
          </label>
          <p className="settings-help">
            Samples always show while your library is empty. Once your own models appear, they hide
            unless this is on.
          </p>
        </>
      )}

      <SearchSettings mode={searchMode} onChange={onSearchModeChange} />
      <ThumbnailSettings api={api} readOnly={readOnly} />
      <PreviewSettings />
      <PictureSettings />
    </section>
  );
}
