import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { readdir, stat } from 'node:fs/promises';
import path from 'node:path';
import {
  ZIP_EXTENSION,
  type Folder,
  type ModelPartInfo,
  type ScanProgress,
  type ScanSummary,
} from '@layerloft/shared';
import type { Db } from '../db/database.js';
import {
  insertModel,
  listFileRecords,
  listFolders,
  markFileMissing,
  markPresent,
  touchFile,
  type FileRecord,
} from './repository.js';
import { listZipModels } from './zip.js';

export interface ScanOptions {
  /** Clock, replaceable in tests. */
  now?: () => Date;
  /** How many files to hash at the same time. */
  hashConcurrency?: number;
  /** Called as the scan moves along, so a page can show where it is. */
  onProgress?: (progress: ScanProgress) => void;
}

interface FileInfo {
  path: string;
  name: string;
  size: number;
  mtimeMs: number;
}

interface HashedFile extends FileInfo {
  hash: string;
}

type StatResult =
  { kind: 'ok'; info: FileInfo } | { kind: 'gone' } | { kind: 'error'; message: string };

/** SHA-256 of a file's content, as hex. Only reads the file. */
export async function hashFile(filePath: string): Promise<string> {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(filePath)) {
    hash.update(chunk as Buffer);
  }
  return hash.digest('hex');
}

function isZip(file: { path: string }): boolean {
  return path.extname(file.path).toLowerCase() === ZIP_EXTENSION;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

async function statFile(filePath: string): Promise<StatResult> {
  try {
    const stats = await stat(filePath);
    if (!stats.isFile()) {
      return { kind: 'gone' };
    }
    return {
      kind: 'ok',
      info: {
        path: filePath,
        name: path.basename(filePath),
        size: stats.size,
        mtimeMs: Math.floor(stats.mtimeMs),
      },
    };
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === 'ENOENT' || code === 'ENOTDIR') {
      return { kind: 'gone' };
    }
    // Anything else (permissions, a flaky network share) does not prove the
    // file is gone, so the caller leaves the model alone.
    return { kind: 'error', message: errorMessage(error) };
  }
}

/**
 * Collects the model files in a folder. Symbolic links are skipped, so a link
 * cannot make the scan loop or leave the folder.
 */
async function walkFolder(
  folder: Folder,
  found: Map<string, FileInfo>,
  errors: string[],
  onFolder?: (dir: string) => void,
): Promise<void> {
  const extensions = new Set(folder.extensions);
  const pending = [folder.path];

  for (let dir = pending.pop(); dir !== undefined; dir = pending.pop()) {
    onFolder?.(dir);
    let entries;
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch (error) {
      errors.push(`Cannot read folder ${dir}: ${errorMessage(error)}`);
      continue;
    }

    for (const entry of entries) {
      const fullPath = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (folder.recursive) {
          pending.push(fullPath);
        }
      } else if (entry.isFile() && extensions.has(path.extname(entry.name).toLowerCase())) {
        const result = await statFile(fullPath);
        if (result.kind === 'ok') {
          found.set(fullPath, result.info);
        } else if (result.kind === 'error') {
          errors.push(`Cannot read ${fullPath}: ${result.message}`);
        }
      }
    }
  }
}

async function mapLimit<T, R>(
  items: T[],
  limit: number,
  fn: (item: T) => Promise<R>,
): Promise<R[]> {
  const results: R[] = new Array<R>(items.length);
  let next = 0;

  async function worker(): Promise<void> {
    while (next < items.length) {
      const index = next++;
      results[index] = await fn(items[index] as T);
    }
  }

  const workers = Math.min(Math.max(limit, 1), items.length);
  await Promise.all(Array.from({ length: workers }, worker));
  return results;
}

/**
 * Scans every watched folder and brings the library up to date.
 *
 * - New files are hashed and added.
 * - Files whose size and modification time did not change are not read again.
 * - A new file whose content hash matches a model that disappeared is that
 *   model, moved. Its tags and notes stay with it.
 * - Models whose file is gone are marked missing, not deleted.
 * - A missing model whose file shows up again is restored.
 * - A zip with model files inside is one model. The zip is hashed as a whole,
 *   and only its index is read to list the model files inside. A zip with no
 *   model files is not a model, and an unreadable zip is reported and skipped.
 *
 * The scan only reads files. It never writes to, renames, or deletes them.
 */
export async function scanLibrary(db: Db, options: ScanOptions = {}): Promise<ScanSummary> {
  const now = options.now ?? (() => new Date());
  const summary: ScanSummary = {
    added: 0,
    updated: 0,
    moved: 0,
    restored: 0,
    markedMissing: 0,
    unchanged: 0,
    errors: [],
  };

  const report = (progress: ScanProgress): void => options.onProgress?.(progress);

  // 1. Find the files that are in the watched folders right now.
  const found = new Map<string, FileInfo>();
  for (const folder of listFolders(db)) {
    await walkFolder(folder, found, summary.errors, (dir) =>
      report({ phase: 'finding', done: found.size, total: null, current: dir }),
    );
  }

  // 2. Compare them with what the library already knows.
  const known = listFileRecords(db);
  const knownPaths = new Set(known.map((file) => file.path));
  const unchanged: FileRecord[] = [];
  let changed: { model: FileRecord; file: FileInfo }[] = [];
  const vanished: FileRecord[] = [];

  for (const model of known) {
    let file = found.get(model.path);
    if (file === undefined) {
      // Not in a watched folder (or its folder is gone). Ask the file system.
      const result = await statFile(model.path);
      if (result.kind === 'gone') {
        vanished.push(model);
        continue;
      }
      if (result.kind === 'error') {
        summary.errors.push(`Cannot read ${model.path}: ${result.message}`);
        continue;
      }
      file = result.info;
    }
    if (file.size === model.size && file.mtimeMs === model.mtimeMs) {
      unchanged.push(model);
    } else {
      changed.push({ model, file });
    }
  }

  let newFiles = [...found.values()].filter((file) => !knownPaths.has(file.path));

  // 3. Read the index of each new or changed zip, before hashing anything.
  // This is cheap, and it keeps zips without models from being hashed on
  // every scan.
  const zipParts = new Map<string, ModelPartInfo[]>();
  const unreadableZips = new Set<string>();
  const zips = [...changed.map((entry) => entry.file), ...newFiles].filter(isZip);
  let zipsDone = 0;
  await mapLimit(zips, options.hashConcurrency ?? 4, async (file) => {
    report({ phase: 'zips', done: zipsDone, total: zips.length, current: file.path });
    try {
      zipParts.set(file.path, await listZipModels(file.path));
    } catch (error) {
      unreadableZips.add(file.path);
      summary.errors.push(`Cannot read zip ${file.path}: ${errorMessage(error)}`);
    }
    zipsDone++;
    report({ phase: 'zips', done: zipsDone, total: zips.length, current: file.path });
  });
  // A zip that cannot be read right now (for example one still being
  // downloaded) is left as it is and tried again on the next scan.
  changed = changed.filter((entry) => !unreadableZips.has(entry.file.path));
  newFiles = newFiles.filter(
    (file) =>
      !unreadableZips.has(file.path) && !(isZip(file) && zipParts.get(file.path)?.length === 0),
  );

  // 4. Hash the files that are new or changed.
  const toHash = [...changed.map((entry) => entry.file), ...newFiles];
  let hashDone = 0;
  const hashedFiles = await mapLimit(
    toHash,
    options.hashConcurrency ?? 4,
    async (file): Promise<HashedFile | null> => {
      report({ phase: 'hashing', done: hashDone, total: toHash.length, current: file.path });
      try {
        return { ...file, hash: await hashFile(file.path) };
      } catch (error) {
        summary.errors.push(`Cannot read ${file.path}: ${errorMessage(error)}`);
        return null;
      } finally {
        hashDone++;
        report({ phase: 'hashing', done: hashDone, total: toHash.length, current: file.path });
      }
    },
  );
  const hashed = new Map<string, HashedFile>();
  for (const file of hashedFiles) {
    if (file !== null) {
      hashed.set(file.path, file);
    }
  }

  // 5. Write all changes at once.
  report({ phase: 'saving', done: 0, total: null, current: null });
  const timestamp = now();
  db.transaction(() => {
    for (const model of unchanged) {
      if (model.status === 'missing') {
        summary.restored++;
      } else {
        summary.unchanged++;
      }
      touchFile(db, model.id, timestamp);
    }

    for (const { model, file } of changed) {
      const hashedFile = hashed.get(file.path);
      if (hashedFile === undefined) {
        continue;
      }
      markPresent(db, model.id, hashedFile, timestamp, zipParts.get(file.path));
      if (model.status === 'missing') {
        summary.restored++;
      } else {
        summary.updated++;
      }
    }

    const vanishedByHash = new Map<string, FileRecord[]>();
    for (const model of vanished) {
      const sameHash = vanishedByHash.get(model.hash) ?? [];
      sameHash.push(model);
      vanishedByHash.set(model.hash, sameHash);
    }
    const matched = new Set<number>();

    for (const file of newFiles) {
      const hashedFile = hashed.get(file.path);
      if (hashedFile === undefined) {
        continue;
      }
      const match = vanishedByHash.get(hashedFile.hash)?.shift();
      if (match === undefined) {
        insertModel(db, hashedFile, 'scan', timestamp, zipParts.get(file.path));
        summary.added++;
      } else {
        markPresent(db, match.id, hashedFile, timestamp, zipParts.get(file.path));
        matched.add(match.id);
        if (match.status === 'missing') {
          summary.restored++;
        } else {
          summary.moved++;
        }
      }
    }

    for (const model of vanished) {
      if (!matched.has(model.id) && model.status === 'present') {
        markFileMissing(db, model.id, timestamp);
        summary.markedMissing++;
      }
    }
  })();

  return summary;
}
