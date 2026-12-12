import { MAX_NOTES_LENGTH } from '@layerloft/shared';
import { useEffect, useRef, useState } from 'react';
import { NoteText } from '../notes/NoteText';

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * Edits that were not saved yet, by model id. They survive going to another
 * page and back, but not a reload (the browser warns before that).
 */
const drafts = new Map<number, string>();

/** Forgets every unsaved change. For tests. */
export function clearNoteDrafts(): void {
  drafts.clear();
}

/** What the notes box needs to read and save one model's note. */
export interface NotesEditing {
  load: () => Promise<string>;
  save: (text: string) => Promise<string>;
  /** True when the note can be read but not changed, for someone who is not signed in. */
  readOnly?: boolean;
}

/**
 * The note of one model: shown with its formatting, with a button to edit it.
 * Nothing is saved until Save notes is pressed. The note is Layerloft's own
 * data, never written to the model file.
 */
export function NotesEditor({ modelId, notes }: { modelId: number; notes: NotesEditing }) {
  const [saved, setSaved] = useState<string | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [editing, setEditing] = useState(false);
  const [text, setText] = useState('');
  const [restored, setRestored] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [discarding, setDiscarding] = useState(false);
  // The latest functions, without loading the note again when the page redraws.
  const latest = useRef(notes);
  useEffect(() => {
    latest.current = notes;
  });

  useEffect(() => {
    let cancelled = false;
    latest.current.load().then(
      (loaded) => {
        if (cancelled) return;
        setSaved(loaded);
        const draft = drafts.get(modelId);
        if (draft !== undefined) {
          setText(draft);
          setEditing(true);
          setRestored(true);
        }
      },
      (caught: unknown) => {
        if (!cancelled) setLoadError(errorMessage(caught));
      },
    );
    return () => {
      cancelled = true;
    };
  }, [modelId]);

  const dirty = editing && saved !== null && text !== saved;

  useEffect(() => {
    if (!dirty) {
      return;
    }
    const warn = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [dirty]);

  function change(next: string) {
    setText(next);
    setDiscarding(false);
    if (next === saved) {
      drafts.delete(modelId);
    } else {
      drafts.set(modelId, next);
    }
  }

  function startEditing() {
    setText(saved ?? '');
    setEditing(true);
    setError(null);
    setRestored(false);
  }

  function stopEditing() {
    drafts.delete(modelId);
    setEditing(false);
    setDiscarding(false);
    setRestored(false);
    setError(null);
  }

  async function save() {
    setBusy(true);
    setError(null);
    try {
      setSaved(await latest.current.save(text));
      stopEditing();
    } catch (caught) {
      setError(`Couldn’t save your notes. ${errorMessage(caught)}`);
    } finally {
      setBusy(false);
    }
  }

  if (loadError !== null) {
    return (
      <p className="notice notice-error" role="alert">
        Couldn’t load your notes. {loadError}
      </p>
    );
  }
  if (saved === null) {
    return (
      <p className="loading" role="status">
        Loading notes…
      </p>
    );
  }

  if (!editing) {
    return (
      <div className="notes">
        {saved === '' ? <p className="notes-empty">No notes yet.</p> : <NoteText text={saved} />}
        {notes.readOnly !== true && (
          <button type="button" onClick={startEditing}>
            {saved === '' ? 'Add notes' : 'Edit notes'}
          </button>
        )}
      </div>
    );
  }

  return (
    <form
      className="notes"
      onSubmit={(event) => {
        event.preventDefault();
        void save();
      }}
    >
      {restored && (
        <p className="notice notice-info" role="status">
          Your unsaved changes from earlier are back.
        </p>
      )}
      <textarea
        className="notes-input"
        rows={6}
        value={text}
        maxLength={MAX_NOTES_LENGTH}
        aria-label="Notes"
        onChange={(event) => change(event.target.value)}
      />
      <p className="settings-help">
        {text.length.toLocaleString()} of {MAX_NOTES_LENGTH.toLocaleString()} characters. Format
        with **bold**, *italic*, “- ” for a bullet list, and “1. ” for a numbered list. Links and
        pictures are shown as plain text.
      </p>
      {error !== null && (
        <p className="notice notice-error" role="alert">
          {error}
        </p>
      )}
      <div className="notes-actions">
        <button type="submit" disabled={busy}>
          Save notes
        </button>
        {discarding ? (
          <>
            <span className="notes-confirm" role="alert">
              Discard your changes?
            </span>
            <button type="button" className="danger" onClick={stopEditing}>
              Discard
            </button>
            <button type="button" onClick={() => setDiscarding(false)}>
              Keep editing
            </button>
          </>
        ) : (
          <button
            type="button"
            disabled={busy}
            onClick={() => (dirty ? setDiscarding(true) : stopEditing())}
          >
            Cancel
          </button>
        )}
      </div>
    </form>
  );
}
