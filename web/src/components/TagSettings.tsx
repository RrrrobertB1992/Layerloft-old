import { MAX_TAG_NAME_LENGTH, type TagSummary } from '@layerloft/shared';
import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import type { LibraryApi } from '../api';

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function modelsLabel(count: number): string {
  return `${count} ${count === 1 ? 'model' : 'models'}`;
}

/** Settings: make, rename, and delete tags. Deleting a tag takes it off its models and changes no file. */
export function TagSettings({
  api,
  changeCount,
  onChanged,
  readOnly = false,
}: {
  api: LibraryApi;
  /** Goes up whenever the server says something changed, so the list reloads. */
  changeCount: number;
  /** Called after a tag was made, renamed or deleted, so the library can reload. */
  onChanged: () => void;
  /** Show the tags, but no way to change them, for someone who is not signed in. */
  readOnly?: boolean;
}) {
  const [tags, setTags] = useState<TagSummary[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [newName, setNewName] = useState('');
  const [renamingId, setRenamingId] = useState<number | null>(null);
  const [renameTo, setRenameTo] = useState('');
  const renameInput = useRef<HTMLInputElement>(null);
  const [confirmingId, setConfirmingId] = useState<number | null>(null);

  // Rename puts the cursor in the name field, with the old name selected, ready to type over.
  useEffect(() => {
    if (renamingId !== null) {
      renameInput.current?.focus();
      renameInput.current?.select();
    }
  }, [renamingId]);

  const load = useCallback(async () => {
    try {
      setTags(await api.listTags());
      setLoadError(null);
    } catch (caught) {
      setLoadError(errorMessage(caught));
    }
  }, [api]);

  useEffect(() => {
    let cancelled = false;
    api.listTags().then(
      (list) => {
        if (!cancelled) {
          setTags(list);
          setLoadError(null);
        }
      },
      (caught: unknown) => {
        if (!cancelled) setLoadError(errorMessage(caught));
      },
    );
    return () => {
      cancelled = true;
    };
  }, [api, changeCount]);

  async function run(action: () => Promise<unknown>, failure: string): Promise<boolean> {
    setError(null);
    try {
      await action();
      await load();
      onChanged();
      return true;
    } catch (caught) {
      setError(`${failure} ${errorMessage(caught)}`);
      return false;
    }
  }

  async function create(event: FormEvent) {
    event.preventDefault();
    if (newName.trim() === '') {
      return;
    }
    if (await run(() => api.createTag(newName.trim()), 'Couldn’t make this tag.')) {
      setNewName('');
    }
  }

  async function rename(event: FormEvent, tag: TagSummary) {
    event.preventDefault();
    if (await run(() => api.renameTag(tag.id, renameTo.trim()), 'Couldn’t rename this tag.')) {
      setRenamingId(null);
    }
  }

  async function remove(tag: TagSummary) {
    if (await run(() => api.deleteTag(tag.id), 'Couldn’t delete this tag.')) {
      setConfirmingId(null);
    }
  }

  return (
    <>
      <h3>Tags</h3>
      <p className="settings-help">
        Tags are labels you put on models, then use to filter the library. They are kept by
        Layerloft only. Your model files are never changed.
      </p>

      {loadError !== null && (
        <div className="notice notice-error" role="alert">
          <p>Couldn’t load your tags. {loadError}</p>
          <button type="button" onClick={() => void load()}>
            Try again
          </button>
        </div>
      )}
      {error !== null && (
        <p className="notice notice-error" role="alert">
          {error}
        </p>
      )}

      {tags !== null && (
        <ul className="folder-list" aria-label="Tags">
          {tags.length === 0 && <li className="folder-empty">No tags yet. Make one below.</li>}
          {tags.map((tag) => (
            <li key={tag.id} className="folder-row">
              <div className="folder-info">
                {renamingId === tag.id ? (
                  <form className="tag-add" onSubmit={(event) => void rename(event, tag)}>
                    <input
                      ref={renameInput}
                      type="text"
                      value={renameTo}
                      maxLength={MAX_TAG_NAME_LENGTH}
                      aria-label={`New name for ${tag.name}`}
                      onChange={(event) => setRenameTo(event.target.value)}
                    />
                    <button type="submit">Save</button>
                    <button type="button" onClick={() => setRenamingId(null)}>
                      Cancel
                    </button>
                  </form>
                ) : (
                  <>
                    <p className="folder-path">{tag.name}</p>
                    <p className="folder-meta">{modelsLabel(tag.modelCount)}</p>
                  </>
                )}
                {confirmingId === tag.id && (
                  <p className="folder-confirm" role="alert">
                    Delete this tag? It will be taken off its {modelsLabel(tag.modelCount)}. The
                    models and their files stay as they are.
                  </p>
                )}
              </div>
              {!readOnly &&
                renamingId !== tag.id &&
                (confirmingId === tag.id ? (
                  <div className="folder-actions">
                    <button type="button" onClick={() => setConfirmingId(null)}>
                      Cancel
                    </button>
                    <button type="button" className="danger" onClick={() => void remove(tag)}>
                      Delete tag
                    </button>
                  </div>
                ) : (
                  <div className="folder-actions">
                    <button
                      type="button"
                      aria-label={`Rename ${tag.name}`}
                      onClick={() => {
                        setRenamingId(tag.id);
                        setRenameTo(tag.name);
                        setConfirmingId(null);
                        setError(null);
                      }}
                    >
                      Rename
                    </button>
                    <button
                      type="button"
                      aria-label={`Delete ${tag.name}`}
                      onClick={() => {
                        setConfirmingId(tag.id);
                        setRenamingId(null);
                        setError(null);
                      }}
                    >
                      Delete
                    </button>
                  </div>
                ))}
            </li>
          ))}
        </ul>
      )}

      {!readOnly && (
        <form className="tag-add" onSubmit={(event) => void create(event)}>
          <input
            type="text"
            value={newName}
            maxLength={MAX_TAG_NAME_LENGTH}
            placeholder="New tag name"
            aria-label="New tag name"
            onChange={(event) => setNewName(event.target.value)}
          />
          <button type="submit">Make tag</button>
        </form>
      )}
    </>
  );
}
