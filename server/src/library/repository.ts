import path from 'node:path';
import type {
  Folder,
  FolderSummary,
  Model,
  ModelFile,
  ModelPart,
  ModelPartInfo,
  ModelSource,
  ModelStatus,
  Tag,
} from '@layerloft/shared';
import type { Db } from '../db/database.js';
import { pieceThumbnailKey } from '../thumbnails/pieceHash.js';
import { tagsOfAllModels } from './tags.js';

interface FolderRow {
  id: number;
  path: string;
  recursive: number;
  extensions: string;
  auto_scan: number;
  rescan_minutes: number | null;
  created_at: string;
}

interface ModelRow {
  id: number;
  name: string;
  status: ModelStatus;
  source: ModelSource;
  first_seen_at: string;
  last_seen_at: string;
  notes: string;
  missing_since: string | null;
}

interface FileRow {
  id: number;
  model_id: number;
  path: string;
  name: string;
  size: number;
  mtime_ms: number;
  hash: string;
  status: ModelStatus;
  missing_since: string | null;
}

interface PartRow {
  id: number;
  file_id: number;
  name: string;
  size: number;
}

/** A file of a model, with the id of the model it belongs to. */
export interface FileRecord extends Omit<ModelFile, 'parts'> {
  modelId: number;
}

/** What the scanner knows about a file on disk. */
export interface FileDetails {
  path: string;
  name: string;
  size: number;
  mtimeMs: number;
  hash: string;
}

function toFolder(row: FolderRow): Folder {
  return {
    id: row.id,
    path: row.path,
    recursive: row.recursive === 1,
    extensions: row.extensions.split(','),
    autoScan: row.auto_scan === 1,
    rescanMinutes: row.rescan_minutes,
    createdAt: row.created_at,
  };
}

function toFile(row: FileRow): FileRecord {
  return {
    id: row.id,
    modelId: row.model_id,
    path: row.path,
    name: row.name,
    size: row.size,
    mtimeMs: row.mtime_ms,
    hash: row.hash,
    status: row.status,
    missingSince: row.missing_since,
  };
}

function toModelFile(file: FileRecord, parts: ModelPart[]): ModelFile {
  return {
    id: file.id,
    path: file.path,
    name: file.name,
    size: file.size,
    mtimeMs: file.mtimeMs,
    hash: file.hash,
    status: file.status,
    missingSince: file.missingSince,
    parts,
  };
}

function toModel(row: ModelRow, files: ModelFile[], tags: Tag[]): Model | null {
  const first = files[0];
  if (first === undefined) {
    return null;
  }
  return {
    id: row.id,
    path: first.path,
    name: row.name,
    size: first.size,
    mtimeMs: first.mtimeMs,
    hash: first.hash,
    status: row.status,
    source: row.source,
    firstSeenAt: row.first_seen_at,
    lastSeenAt: row.last_seen_at,
    missingSince: row.missing_since,
    files,
    tags,
    hasNotes: row.notes !== '',
  };
}

export function listFolders(db: Db): Folder[] {
  const rows = db.prepare('SELECT * FROM folders ORDER BY path').all() as FolderRow[];
  return rows.map(toFolder);
}

/** True if a file at `filePath` is in the watched folder, going by where it is. */
export function folderCovers(folder: Folder, filePath: string): boolean {
  const relative = path.relative(folder.path, filePath);
  if (relative === '' || relative.startsWith('..') || path.isAbsolute(relative)) {
    return false;
  }
  return folder.recursive || path.dirname(relative) === '.';
}

export function listFolderSummaries(
  db: Db,
): Omit<FolderSummary, 'watching' | 'watchError' | 'nextRescanAt'>[] {
  const folders = listFolders(db);
  const models = listModels(db);
  return folders.map((folder) => {
    const inside = models.filter((model) =>
      model.files.some((file) => folderCovers(folder, file.path)),
    );
    return {
      ...folder,
      modelCount: inside.length,
      missingCount: inside.filter((model) => model.status === 'missing').length,
    };
  });
}

/** True if a scan of the folder finds this file: it is inside, and has one of the folder's file types. */
export function folderScans(folder: Folder, filePath: string): boolean {
  return (
    folderCovers(folder, filePath) &&
    folder.extensions.includes(path.extname(filePath).toLowerCase())
  );
}

/**
 * Changes the options of a watched folder. Models whose files the folder found
 * and that no watched folder scans any more are removed from the library, with
 * their tags and notes, like when a folder is removed. A model with some files
 * left keeps them. Only Layerloft's own database changes, never a model file.
 * With `dryRun` nothing is changed, and the count says what would be removed.
 * Returns null if there is no such folder.
 */
export function updateFolder(
  db: Db,
  id: number,
  changes: {
    autoScan?: boolean;
    rescanMinutes?: number | null;
    recursive?: boolean;
    extensions?: string[];
  },
  dryRun = false,
): { folder: Folder; removedModels: number } | null {
  return db.transaction(() => {
    const folders = listFolders(db);
    const before = folders.find((folder) => folder.id === id);
    if (before === undefined) {
      return null;
    }
    const after: Folder = {
      ...before,
      autoScan: changes.autoScan ?? before.autoScan,
      rescanMinutes:
        changes.rescanMinutes === undefined ? before.rescanMinutes : changes.rescanMinutes,
      recursive: changes.recursive ?? before.recursive,
      extensions: changes.extensions ?? before.extensions,
    };
    const now = folders.map((folder) => (folder.id === id ? after : folder));

    const sources = new Map(
      (
        db.prepare('SELECT id, source FROM models').all() as { id: number; source: ModelSource }[]
      ).map((row) => [row.id, row.source]),
    );
    const dropped = listFileRecords(db).filter(
      (file) =>
        sources.get(file.modelId) === 'scan' &&
        folderCovers(before, file.path) &&
        !now.some((folder) => folderScans(folder, file.path)),
    );

    const filesOfModel = new Map<number, number>();
    for (const file of listFileRecords(db)) {
      filesOfModel.set(file.modelId, (filesOfModel.get(file.modelId) ?? 0) + 1);
    }
    const droppedOfModel = new Map<number, number>();
    for (const file of dropped) {
      droppedOfModel.set(file.modelId, (droppedOfModel.get(file.modelId) ?? 0) + 1);
    }
    const removedModels = [...droppedOfModel].filter(
      ([modelId, count]) => count === filesOfModel.get(modelId),
    ).length;

    if (!dryRun) {
      db.prepare(
        'UPDATE folders SET auto_scan = ?, rescan_minutes = ?, recursive = ?, extensions = ? WHERE id = ?',
      ).run(
        after.autoScan ? 1 : 0,
        after.rescanMinutes,
        after.recursive ? 1 : 0,
        after.extensions.join(','),
        id,
      );
      for (const file of dropped) {
        db.prepare('DELETE FROM model_files WHERE id = ?').run(file.id);
      }
      for (const modelId of droppedOfModel.keys()) {
        if (droppedOfModel.get(modelId) === filesOfModel.get(modelId)) {
          db.prepare('DELETE FROM models WHERE id = ?').run(modelId);
        } else {
          refreshModel(db, modelId);
        }
      }
    }
    return { folder: dryRun ? before : after, removedModels };
  })();
}

/**
 * Removes a watched folder, and removes from the library the files that were
 * found by scanning it, unless another watched folder also covers them. A model
 * with no files left is removed too. This only changes Layerloft's own
 * database. No model file is touched.
 * Returns null if there is no such folder.
 */
export function removeFolder(db: Db, id: number): { removedModels: number } | null {
  return db.transaction(() => {
    const folders = listFolders(db);
    const removed = folders.find((folder) => folder.id === id);
    if (removed === undefined) {
      return null;
    }
    db.prepare('DELETE FROM folders WHERE id = ?').run(id);
    const remaining = folders.filter((folder) => folder.id !== id);

    const sources = new Map(
      (
        db.prepare('SELECT id, source FROM models').all() as { id: number; source: ModelSource }[]
      ).map((row) => [row.id, row.source]),
    );
    const touched = new Set<number>();
    for (const file of listFileRecords(db)) {
      if (
        sources.get(file.modelId) === 'scan' &&
        folderCovers(removed, file.path) &&
        !remaining.some((folder) => folderCovers(folder, file.path))
      ) {
        db.prepare('DELETE FROM model_files WHERE id = ?').run(file.id);
        touched.add(file.modelId);
      }
    }

    let removedModels = 0;
    for (const modelId of touched) {
      const left = db
        .prepare('SELECT COUNT(*) AS n FROM model_files WHERE model_id = ?')
        .get(modelId) as { n: number };
      if (left.n === 0) {
        db.prepare('DELETE FROM models WHERE id = ?').run(modelId);
        removedModels++;
      } else {
        refreshModel(db, modelId);
      }
    }
    return { removedModels };
  })();
}

export function addFolder(
  db: Db,
  folder: { path: string; recursive: boolean; extensions: string[]; autoScan: boolean },
  now: Date,
): Folder {
  const result = db
    .prepare(
      'INSERT INTO folders (path, recursive, extensions, auto_scan, created_at) VALUES (?, ?, ?, ?, ?)',
    )
    .run(
      folder.path,
      folder.recursive ? 1 : 0,
      folder.extensions.join(','),
      folder.autoScan ? 1 : 0,
      now.toISOString(),
    );
  const row = db
    .prepare('SELECT * FROM folders WHERE id = ?')
    .get(result.lastInsertRowid) as FolderRow;
  return toFolder(row);
}

/** Every file of every model, in the order they were added. */
export function listFileRecords(db: Db): FileRecord[] {
  const rows = db.prepare('SELECT * FROM model_files ORDER BY id').all() as FileRow[];
  return rows.map(toFile);
}

/** One model file inside a zip, by its id, or null if the library has no such part. */
export function getPartRecord(
  db: Db,
  id: number,
): { id: number; fileId: number; name: string; size: number } | null {
  const row = db.prepare('SELECT * FROM model_parts WHERE id = ?').get(id) as PartRow | undefined;
  return row === undefined
    ? null
    : { id: row.id, fileId: row.file_id, name: row.name, size: row.size };
}

/** One file of a model, by its id, or null if the library has no such file. */
export function getFileRecord(db: Db, id: number): FileRecord | null {
  const row = db.prepare('SELECT * FROM model_files WHERE id = ?').get(id) as FileRow | undefined;
  return row === undefined ? null : toFile(row);
}

export function listModels(db: Db, status?: ModelStatus): Model[] {
  const rows = (
    status === undefined
      ? db.prepare('SELECT * FROM models ORDER BY name COLLATE NOCASE, id').all()
      : db
          .prepare('SELECT * FROM models WHERE status = ? ORDER BY name COLLATE NOCASE, id')
          .all(status)
  ) as ModelRow[];

  const partsByFile = new Map<number, PartRow[]>();
  const partRows = db.prepare('SELECT * FROM model_parts ORDER BY name, id').all() as PartRow[];
  for (const row of partRows) {
    const parts = partsByFile.get(row.file_id) ?? [];
    parts.push(row);
    partsByFile.set(row.file_id, parts);
  }

  const filesByModel = new Map<number, ModelFile[]>();
  for (const file of listFileRecords(db)) {
    const files = filesByModel.get(file.modelId) ?? [];
    const parts: ModelPart[] = (partsByFile.get(file.id) ?? []).map((row) => ({
      id: row.id,
      name: row.name,
      size: row.size,
      thumbnail: pieceThumbnailKey(file.hash, row.name),
    }));
    files.push(toModelFile(file, parts));
    filesByModel.set(file.modelId, files);
  }

  const tagsByModel = tagsOfAllModels(db);
  const models: Model[] = [];
  for (const row of rows) {
    const model = toModel(row, filesByModel.get(row.id) ?? [], tagsByModel.get(row.id) ?? []);
    if (model !== null) {
      models.push(model);
    }
  }
  return models;
}

/** Replaces the list of model files inside a zip. */
function replaceParts(db: Db, fileId: number, parts: ModelPartInfo[]): void {
  db.prepare('DELETE FROM model_parts WHERE file_id = ?').run(fileId);
  const insert = db.prepare('INSERT INTO model_parts (file_id, name, size) VALUES (?, ?, ?)');
  for (const part of parts) {
    insert.run(fileId, part.name, part.size);
  }
}

/**
 * The next id for a new row: one more than the highest id ever given in that
 * table (see migration 11), so a removed model's id is never given again.
 */
function nextId(table: 'models' | 'model_files'): string {
  return `(SELECT last + 1 FROM id_counters WHERE name = '${table}')`;
}

/** Adds a new model that has one file. `parts` is the list of model files if that file is a zip. */
export function insertModel(
  db: Db,
  file: FileDetails,
  source: ModelSource,
  now: Date,
  parts: ModelPartInfo[] = [],
): void {
  const timestamp = now.toISOString();
  db.transaction(() => {
    const result = db
      .prepare(
        `INSERT INTO models (id, name, status, source, first_seen_at, last_seen_at, missing_since)
         VALUES (${nextId('models')}, ?, 'present', ?, ?, ?, NULL)`,
      )
      .run(file.name, source, timestamp, timestamp);
    const fileResult = db
      .prepare(
        `INSERT INTO model_files (id, model_id, path, name, size, mtime_ms, hash, status, missing_since)
         VALUES (${nextId('model_files')}, ?, ?, ?, ?, ?, ?, 'present', NULL)`,
      )
      .run(result.lastInsertRowid, file.path, file.name, file.size, file.mtimeMs, file.hash);
    replaceParts(db, Number(fileResult.lastInsertRowid), parts);
  })();
}

/**
 * Brings a model's own status up to date from its files. A model is missing
 * if any of its files is missing, since the earliest `missing_since` of those.
 */
function refreshModel(db: Db, modelId: number): void {
  const missing = db
    .prepare(
      `SELECT MIN(missing_since) AS since, COUNT(*) AS n
         FROM model_files WHERE model_id = ? AND status = 'missing'`,
    )
    .get(modelId) as { since: string | null; n: number };
  db.prepare('UPDATE models SET status = ?, missing_since = ? WHERE id = ?').run(
    missing.n > 0 ? 'missing' : 'present',
    missing.n > 0 ? missing.since : null,
    modelId,
  );
}

function modelIdOf(db: Db, fileId: number): number {
  const row = db.prepare('SELECT model_id FROM model_files WHERE id = ?').get(fileId) as
    { model_id: number } | undefined;
  if (row === undefined) {
    throw new Error(`No model file with id ${fileId}`);
  }
  return row.model_id;
}

/**
 * Records that a known file is present, with its current details. If `parts`
 * is given, it replaces the list of model files inside the zip.
 */
export function markPresent(
  db: Db,
  fileId: number,
  file: FileDetails,
  now: Date,
  parts?: ModelPartInfo[],
): void {
  const timestamp = now.toISOString();
  db.transaction(() => {
    const modelId = modelIdOf(db, fileId);
    db.prepare(
      `UPDATE model_files
          SET path = ?, name = ?, size = ?, mtime_ms = ?, hash = ?,
              status = 'present', missing_since = NULL
        WHERE id = ?`,
    ).run(file.path, file.name, file.size, file.mtimeMs, file.hash, fileId);
    if (parts !== undefined) {
      replaceParts(db, fileId, parts);
    }
    // A model with one file is named after that file, so a rename follows.
    const count = db
      .prepare('SELECT COUNT(*) AS n FROM model_files WHERE model_id = ?')
      .get(modelId) as { n: number };
    if (count.n === 1) {
      db.prepare('UPDATE models SET name = ? WHERE id = ?').run(file.name, modelId);
    }
    db.prepare('UPDATE models SET last_seen_at = ? WHERE id = ?').run(timestamp, modelId);
    refreshModel(db, modelId);
  })();
}

/** Records that a known file is still present and has not changed. */
export function touchFile(db: Db, fileId: number, now: Date): void {
  db.transaction(() => {
    const modelId = modelIdOf(db, fileId);
    db.prepare(`UPDATE model_files SET status = 'present', missing_since = NULL WHERE id = ?`).run(
      fileId,
    );
    db.prepare('UPDATE models SET last_seen_at = ? WHERE id = ?').run(now.toISOString(), modelId);
    refreshModel(db, modelId);
  })();
}

export function markFileMissing(db: Db, fileId: number, now: Date): void {
  db.transaction(() => {
    const modelId = modelIdOf(db, fileId);
    db.prepare(`UPDATE model_files SET status = 'missing', missing_since = ? WHERE id = ?`).run(
      now.toISOString(),
      fileId,
    );
    refreshModel(db, modelId);
  })();
}
