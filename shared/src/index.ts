/** Types and constants shared by the Layerloft server and web UI. */

import { GCODE_EXTENSION } from './gcode.js';

export const APP_NAME = 'Layerloft';

/** File extensions treated as 3D models, whether they are loose files or inside a zip. */
export const DEFAULT_MODEL_EXTENSIONS: readonly string[] = [
  '.stl',
  '.3mf',
  '.obj',
  '.step',
  '.stp',
];

/** Extension of zip files. A zip with model files inside is one model. */
export const ZIP_EXTENSION = '.zip';

/**
 * File extensions a newly added watched folder scans for: models, zips, and
 * G-code files (sliced prints, which have no model to draw).
 */
export const DEFAULT_FOLDER_EXTENSIONS: readonly string[] = [
  ...DEFAULT_MODEL_EXTENSIONS,
  ZIP_EXTENSION,
  GCODE_EXTENSION,
];

/** Response body of `GET /api/health`. */
export interface HealthResponse {
  status: 'ok';
  name: typeof APP_NAME;
}

/** A folder that Layerloft scans for models. */
/** How often a folder can be rescanned on a schedule, in minutes: 15 minutes, 1 hour, 6 hours, a day. */
export const RESCAN_MINUTES_CHOICES = [15, 60, 360, 1440] as const;

export interface Folder {
  id: number;
  /** Absolute path on the machine that runs the server. */
  path: string;
  recursive: boolean;
  /** Lowercase file extensions with a leading dot, for example `.stl`. */
  extensions: string[];
  /**
   * When on, Layerloft watches the folder and scans it soon after files are
   * added, changed, moved, renamed or deleted. When off, the folder is only
   * scanned when someone starts a scan.
   */
  autoScan: boolean;
  /**
   * How often to scan on a schedule, in minutes, one of `RESCAN_MINUTES_CHOICES`,
   * or null for no schedule. For folders that can't be watched, such as network drives.
   */
  rescanMinutes: number | null;
  createdAt: string;
}

/** Request body of `POST /api/folders`. */
export interface AddFolderRequest {
  path: string;
  recursive?: boolean;
  /** Defaults to the model types and `.zip`. */
  extensions?: string[];
  /** Defaults to true. */
  autoScan?: boolean;
}

/**
 * Request body of `PATCH /api/folders/:id`. Send the options to change, at
 * least one. Narrowing a folder (no subfolders, fewer file types) removes the
 * models that no watched folder covers any more from the library. No file is
 * touched.
 */
export interface UpdateFolderRequest {
  autoScan?: boolean;
  /** One of `RESCAN_MINUTES_CHOICES`, or null to turn the schedule off. */
  rescanMinutes?: number | null;
  recursive?: boolean;
  /** File extensions with or without the leading dot. At least one. */
  extensions?: string[];
  /** Change nothing, and only say how many models would be removed. */
  dryRun?: boolean;
}

/** Response body of `PATCH /api/folders/:id`. */
export interface UpdateFolderResponse extends FolderSummary {
  /** Models removed from the library because of the change (with `dryRun`, that would be). */
  removedModels: number;
}

/** A watched folder with how many models Layerloft knows inside it. */
export interface FolderSummary extends Folder {
  /** Models inside this folder, present or missing. */
  modelCount: number;
  /** How many of those models are currently missing. */
  missingCount: number;
  /** True while Layerloft is watching this folder for changes. */
  watching: boolean;
  /** Why auto-scan is on but the folder could not be watched, if that is so. */
  watchError: string | null;
  /** When the next scheduled scan is due (an ISO date), or null when the folder has no schedule. */
  nextRescanAt: string | null;
}

export interface FoldersResponse {
  folders: FolderSummary[];
}

/** Response body of `DELETE /api/folders/:id`. */
export interface RemoveFolderResponse {
  /** Models that were inside the folder and are now removed from the library. */
  removedModels: number;
}

/** Response body of `GET /api/browse`: the sub-folders of one folder on the server. */
export interface BrowseResponse {
  /** The folder that was listed, as an absolute path. */
  path: string;
  /** The folder above it, or null at the top of the file system. */
  parent: string | null;
  /** Names of the sub-folders, sorted. Files are never listed. */
  folders: string[];
}

/**
 * `present`: the file was there the last time it was checked.
 * `missing`: the file could not be found. Its tags and notes are kept, and it
 * is restored automatically if the same file shows up again.
 */
export type ModelStatus = 'present' | 'missing';

/**
 * `scan`: found by scanning a folder.
 * `manual`: added by hand (not implemented yet).
 * `sample`: ships with Layerloft in its `samples` folder. Samples are never
 * stored in the library database and cannot be changed.
 */
export type ModelSource = 'scan' | 'manual' | 'sample';

/** A model file found inside a zip. Read from the zip's index, never extracted. */
export interface ModelPartInfo {
  /** Path of the entry inside the zip, for example `parts/lid.stl`. */
  name: string;
  /** Uncompressed size in bytes. */
  size: number;
}

export interface ModelPart extends ModelPartInfo {
  id: number;
  /** Name of this piece's thumbnail, for `/api/thumbnails/<name>`. It exists once the piece is drawn. */
  thumbnail: string;
}

/** One file of a model. */
export interface ModelFile {
  id: number;
  /** Absolute path of the file. Layerloft never modifies this file. */
  path: string;
  name: string;
  /** Size in bytes. */
  size: number;
  /** Modification time in milliseconds since the epoch. */
  mtimeMs: number;
  /** SHA-256 of the file content, as hex. */
  hash: string;
  status: ModelStatus;
  /** When the file was first noticed missing, or null if it is present. */
  missingSince: string | null;
  /**
   * The model files inside this file, if it is a zip. Empty for any other
   * file. The zip is one file with one hash, and its parts are not hashed.
   */
  parts: ModelPart[];
}

/** A label that can be put on models. Tags are Layerloft's own data, never written to a model file. */
export interface Tag {
  id: number;
  name: string;
}

/** The longest a tag name may be, in characters. */
export const MAX_TAG_NAME_LENGTH = 40;

// eslint-disable-next-line no-control-regex
const CONTROL_CHARACTERS = /[\u0000-\u001f\u007f]/;

/**
 * Cleans up a tag name the way the server stores it: extra spaces are
 * removed and runs of spaces become one. Returns null if nothing usable is left
 * (empty, too long, or has control characters).
 */
export function cleanTagName(name: string): string | null {
  const cleaned = name.replace(/\s+/g, ' ').trim();
  if (cleaned === '' || cleaned.length > MAX_TAG_NAME_LENGTH || CONTROL_CHARACTERS.test(cleaned)) {
    return null;
  }
  return cleaned;
}

/**
 * The longest a note may be, in characters. Notes are short reminders. A
 * long description is a different thing, and may come later.
 */
export const MAX_NOTES_LENGTH = 1000;

// eslint-disable-next-line no-control-regex
const NOTE_CONTROL_CHARACTERS = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/;

/**
 * Cleans up a note the way the server stores it: line endings become `\n`
 * and blank space at the start and end is removed. An empty result means no
 * note. Returns null if the note is too long or has control characters
 * (line breaks and tabs are fine).
 */
export function cleanNotes(text: string): string | null {
  const cleaned = text.replace(/\r\n?/g, '\n').trim();
  if (cleaned.length > MAX_NOTES_LENGTH || NOTE_CONTROL_CHARACTERS.test(cleaned)) {
    return null;
  }
  return cleaned;
}

/** One entry of `GET /api/notes`: the note of a model that has one. */
export interface NoteEntry {
  id: number;
  notes: string;
}

/** Response body of `GET /api/notes`: every note, so the library can search them in the browser. */
export interface AllNotesResponse {
  notes: NoteEntry[];
}

/** Response body of `GET` and `PUT /api/models/:id/notes`. An empty string means no note. */
export interface NotesResponse {
  notes: string;
}

/** Request body of `PUT /api/models/:id/notes`. An empty string removes the note. */
export interface SetNotesRequest {
  notes: string;
}

/** A tag with how many models have it. */
export interface TagSummary extends Tag {
  modelCount: number;
}

/** Response body of `GET /api/tags`: every tag, sorted by name. */
export interface TagsResponse {
  tags: TagSummary[];
}

/** Request body of `POST /api/tags` and `PATCH /api/tags/:id`. */
export interface TagNameRequest {
  name: string;
}

/** Response body of `DELETE /api/tags/:id`. */
export interface RemoveTagResponse {
  /** Models that had the tag. They are not changed otherwise. */
  modelCount: number;
}

/**
 * Response body of the calls that change the tags of one model: the tags that
 * model has now, sorted by name.
 */
export interface ModelTagsResponse {
  tags: Tag[];
}

export interface Model {
  id: number;
  /** Path of the model's first file. Same as `files[0].path`. */
  path: string;
  name: string;
  /** Size in bytes of the first file. */
  size: number;
  /** Modification time of the first file, in milliseconds since the epoch. */
  mtimeMs: number;
  /** SHA-256 of the first file's content, as hex. */
  hash: string;
  /** `missing` if any of the model's files is missing. */
  status: ModelStatus;
  source: ModelSource;
  firstSeenAt: string;
  lastSeenAt: string;
  /** When a file was first noticed missing, or null if every file is present. */
  missingSince: string | null;
  /**
   * The files of this model. Every model has at least one. For now every
   * model has exactly one file.
   */
  files: ModelFile[];
  /** The tags on this model, sorted by name. Samples have none and can't be tagged. */
  tags: Tag[];
  /** True if the model has a note. The note itself is loaded on the model's page. Samples have none. */
  hasNotes: boolean;
}

export interface ModelsResponse {
  models: Model[];
}

/** Response body of `GET /api/samples`. Sample ids are negative. */
export interface SamplesResponse {
  samples: Model[];
}

/** The part of a scan that is running. */
export type ScanPhase = 'finding' | 'zips' | 'hashing' | 'saving';

/** Where a running scan is. */
export interface ScanProgress {
  phase: ScanPhase;
  /** How many files are done in this phase (found so far, while finding). */
  done: number;
  /** How many files this phase has in all, or null when that is not known yet. */
  total: number | null;
  /** The file or folder being worked on, or null. */
  current: string | null;
}

/** What the server sends while a scan runs, and once more when it is over (`scanning` false). */
export interface ScanProgressEvent {
  scanning: boolean;
  progress: ScanProgress | null;
}

/** The name of the server event that carries a `ScanProgressEvent`. */
export const SCAN_PROGRESS_EVENT = 'scan-progress';

/** The shortest and longest owner password. */
export const PASSWORD_MIN_LENGTH = 8;
export const PASSWORD_MAX_LENGTH = 200;

/**
 * Who is looking, and whether they may change things. Anyone can look at the
 * library. Changing anything needs the owner's login, and until a password is
 * set, only the computer that runs the server can change things.
 */
export interface AuthStatus {
  /** True once the owner has set a password. */
  configured: boolean;
  /** True when this browser is logged in as the owner. */
  signedIn: boolean;
  /** True when this browser may change things now. */
  canChange: boolean;
  /** True when no password is set yet and this request may set one (it comes from the server's own computer). */
  canSetUp: boolean;
}

/** Request body of `POST /api/auth/setup` and `POST /api/auth/login`. */
export interface PasswordRequest {
  password: string;
}

/** What a scan changed. */
export interface ScanSummary {
  /** New files added to the library. */
  added: number;
  /** Known files whose content or size changed. */
  updated: number;
  /** Known files found at a new path (matched by content hash). */
  moved: number;
  /** Missing files that were found again. */
  restored: number;
  /** Files that disappeared and were marked missing. */
  markedMissing: number;
  /** Known files that needed no change. */
  unchanged: number;
  /** Problems that did not stop the scan, such as an unreadable folder. */
  errors: string[];
}

export interface ScanResponse {
  summary: ScanSummary;
}

/**
 * Sent on the `GET /api/events` stream as the `library-changed` event when
 * models or watched folders changed, for example after an automatic scan.
 */
export const LIBRARY_CHANGED_EVENT = 'library-changed';

/**
 * Where the static demo keeps the unpacked file of one piece of a sample zip,
 * next to `demo-data.json`. It is named by the piece's id and file type only,
 * never by the name inside the zip, so a zip can't choose where a file goes.
 */
export function demoPartPath(part: { id: number; name: string }): string {
  const base = part.name.slice(part.name.lastIndexOf('/') + 1);
  const dot = base.lastIndexOf('.');
  const extension = dot > 0 ? base.slice(dot).toLowerCase() : '';
  return `parts/${part.id}${/^\.[a-z0-9]{1,8}$/.test(extension) ? extension : ''}`;
}

/**
 * Where the static demo keeps the material library (`.mtl`) of a piece of a
 * sample zip that is an OBJ, next to the unpacked piece. Named by the piece's
 * id only, like `demoPartPath`.
 */
export function demoPartMaterialsPath(part: { id: number }): string {
  return `parts/${part.id}.mtl`;
}

export * from './gcode.js';
export * from './plate.js';
export * from './settings.js';
export * from './threeMfInfo.js';

export { isThumbnailKey, thumbnailFolder } from './thumbnailPaths.js';
