import {
  RESCAN_MINUTES_CHOICES,
  type FolderSummary,
  type UpdateFolderRequest,
  type UpdateFolderResponse,
} from '@layerloft/shared';
import { useState } from 'react';
import { describeRescanEvery } from '../format';

/** The file types a folder can scan for, as the person sees them. */
const FILE_TYPES: { label: string; extensions: string[] }[] = [
  { label: 'STL', extensions: ['.stl'] },
  { label: '3MF', extensions: ['.3mf'] },
  { label: 'OBJ', extensions: ['.obj'] },
  { label: 'STEP', extensions: ['.step', '.stp'] },
  { label: 'Zip', extensions: ['.zip'] },
  { label: 'G-code', extensions: ['.gcode'] },
];

const KNOWN = new Set(FILE_TYPES.flatMap((type) => type.extensions));

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function models(count: number): string {
  return `${count} ${count === 1 ? 'model' : 'models'}`;
}

/**
 * The options of one watched folder: whether it includes subfolders, and which
 * file types it looks for. Changing them so that some models no longer fit
 * removes those models from the library, so the person is told how many and
 * has to confirm. No file is touched.
 */
export function FolderOptions({
  folder,
  update,
  onSaved,
  onCancel,
}: {
  folder: FolderSummary;
  update: (changes: UpdateFolderRequest) => Promise<UpdateFolderResponse>;
  /** Called after the options were saved, with how many models that removed. */
  onSaved: (removedModels: number) => void;
  onCancel: () => void;
}) {
  const [recursive, setRecursive] = useState(folder.recursive);
  const [rescanMinutes, setRescanMinutes] = useState<number | null>(folder.rescanMinutes);
  const [extensions, setExtensions] = useState(() => new Set(folder.extensions));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [confirmRemoving, setConfirmRemoving] = useState<number | null>(null);

  // Extensions that were set through the API and have no checkbox are kept as they are.
  const others = folder.extensions.filter((extension) => !KNOWN.has(extension));
  const unchanged =
    recursive === folder.recursive &&
    rescanMinutes === folder.rescanMinutes &&
    extensions.size === folder.extensions.length &&
    folder.extensions.every((extension) => extensions.has(extension));

  function toggle(types: string[], on: boolean) {
    setConfirmRemoving(null);
    setExtensions((current) => {
      const next = new Set(current);
      for (const extension of types) {
        if (on) next.add(extension);
        else next.delete(extension);
      }
      return next;
    });
  }

  async function save(confirmed: boolean) {
    setBusy(true);
    setError(null);
    const changes: UpdateFolderRequest = {
      recursive,
      extensions: [...extensions],
      // Only said when it changed, so other options are saved as before.
      ...(rescanMinutes === folder.rescanMinutes ? {} : { rescanMinutes }),
    };
    try {
      if (!confirmed) {
        const preview = await update({ ...changes, dryRun: true });
        if (preview.removedModels > 0) {
          setConfirmRemoving(preview.removedModels);
          return;
        }
      }
      const saved = await update(changes);
      onSaved(saved.removedModels);
    } catch (caught) {
      setError(`Couldn’t save the options. ${errorMessage(caught)}`);
    } finally {
      setBusy(false);
    }
  }

  return (
    <form
      className="folder-options"
      aria-label={`Options for ${folder.path}`}
      onSubmit={(event) => {
        event.preventDefault();
        void save(confirmRemoving !== null);
      }}
    >
      <label className="switch">
        <input
          type="checkbox"
          checked={recursive}
          onChange={(event) => {
            setRecursive(event.target.checked);
            setConfirmRemoving(null);
          }}
        />
        Include subfolders
      </label>
      <fieldset className="folder-types">
        <legend>File types</legend>
        {FILE_TYPES.map((type) => (
          <label key={type.label} className="switch">
            <input
              type="checkbox"
              checked={type.extensions.every((extension) => extensions.has(extension))}
              onChange={(event) => toggle(type.extensions, event.target.checked)}
            />
            {type.label}
          </label>
        ))}
        {others.map((extension) => (
          <label key={extension} className="switch">
            <input
              type="checkbox"
              checked={extensions.has(extension)}
              onChange={(event) => toggle([extension], event.target.checked)}
            />
            {extension}
          </label>
        ))}
      </fieldset>
      {extensions.size === 0 && <p className="settings-help">Pick at least one file type.</p>}
      <label className="folder-rescan">
        Rescan on a schedule
        <select
          value={rescanMinutes === null ? '' : String(rescanMinutes)}
          onChange={(event) =>
            setRescanMinutes(event.target.value === '' ? null : Number(event.target.value))
          }
        >
          <option value="">Off</option>
          {RESCAN_MINUTES_CHOICES.map((minutes) => (
            <option key={minutes} value={minutes}>
              {describeRescanEvery(minutes)}
            </option>
          ))}
        </select>
      </label>
      <p className="settings-help">
        For folders that can’t be watched, such as network drives. Every scan covers all your
        folders, and a scan from any other cause starts the wait again.
      </p>
      {confirmRemoving !== null && (
        <p className="folder-confirm" role="alert">
          {confirmRemoving === 1
            ? 'This removes 1 model from Layerloft’s library, with its tags and notes. Your file stays where it is. If you turn the option back on, the file comes back as a new model.'
            : `This removes ${models(confirmRemoving)} from Layerloft’s library, with their tags and notes. Your files stay where they are. If you turn the option back on, the files come back as new models.`}
        </p>
      )}
      {error !== null && (
        <p className="notice notice-error" role="alert">
          {error}
        </p>
      )}
      <div className="folder-actions">
        <button type="button" onClick={onCancel} disabled={busy}>
          Cancel
        </button>
        {confirmRemoving !== null ? (
          <button type="submit" className="danger" disabled={busy}>
            Save and remove {models(confirmRemoving)}
          </button>
        ) : (
          <button type="submit" disabled={busy || unchanged || extensions.size === 0}>
            Save options
          </button>
        )}
      </div>
    </form>
  );
}
