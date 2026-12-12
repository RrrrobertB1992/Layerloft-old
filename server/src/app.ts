import { createReadStream, existsSync } from 'node:fs';
import type { ServerResponse } from 'node:http';
import { lstat, readFile, readdir, stat } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  APP_NAME,
  DEFAULT_FOLDER_EXTENSIONS,
  LIBRARY_CHANGED_EVENT,
  MAX_NOTES_LENGTH,
  RESCAN_MINUTES_CHOICES,
  SCAN_PROGRESS_EVENT,
  type ScanProgress,
  type ScanProgressEvent,
  type AllNotesResponse,
  type FileInfoResponse,
  MAX_TAG_NAME_LENGTH,
  pictureContentType,
  type AddFolderRequest,
  type BrowseResponse,
  type FolderSummary,
  type FoldersResponse,
  type HealthResponse,
  type Model,
  type ModelStatus,
  type ModelTagsResponse,
  type NotesResponse,
  type ModelsResponse,
  type RemoveFolderResponse,
  type RemoveTagResponse,
  type SamplesResponse,
  type ScanResponse,
  type ScanSummary,
  type SetNotesRequest,
  type TagNameRequest,
  type TagsResponse,
  type UpdateFolderRequest,
  type UpdateFolderResponse,
  isGcodeName,
  type GcodeInfo,
  type GcodeInfoResponse,
  MAX_THUMBNAIL_MAX_MB,
  MIN_THUMBNAIL_MAX_MB,
  type SettingsResponse,
  validThumbnailMaxMb,
  isThumbnailKey,
} from '@layerloft/shared';
import fastifyStatic from '@fastify/static';
import Fastify, { type FastifyInstance, type FastifyReply } from 'fastify';
import type { Db } from './db/database.js';
import {
  addFolder,
  folderCovers,
  getFileRecord,
  getPartRecord,
  listFolderSummaries,
  listFolders,
  listModels,
  removeFolder,
  updateFolder,
} from './library/repository.js';
import { getNotes, listNotes, setNotes, type NotesError } from './library/notes.js';
import {
  MAX_NESTED_THREE_MF_BYTES,
  cachedPartPicturePath,
  cachedPicturePath,
  getFileInfo,
  getPartInfo,
  getPartPictureEntryName,
  getPictureEntryName,
  listFilesToRead,
  listPartsToRead,
  readCachedPicture,
  saveFileInfo,
  savePartInfo,
  writeCachedPicture,
} from './library/fileInfo.js';
import {
  readThreeMfContents,
  readThreeMfPicture,
  type ThreeMfContents,
} from './library/threeMfInfo.js';
import { listSamples } from './library/samples.js';
import {
  addTagToModel,
  createTag,
  deleteTag,
  listTags,
  removeTagFromModel,
  renameTag,
  type TagError,
} from './library/tags.js';
import { scanLibrary } from './library/scanner.js';
import {
  MAX_PART_BYTES,
  openZipModelEntry,
  readZipModelEntry,
  ZipEntryError,
} from './library/zip.js';
import { registerAuth } from './auth/routes.js';
import { RescanSchedule } from './library/rescanSchedule.js';
import { FolderWatchers } from './library/watcher.js';
import {
  loadMaterials,
  readHeadOfFile,
  readHeadOfZipEntry,
  siblingReader,
  zipReader,
} from './thumbnails/materials.js';
import { readGcodeInfo } from './library/gcode.js';
import { getServerSettings, saveServerSettings } from './library/settings.js';
import { pictureType } from './thumbnails/embedded.js';
import {
  countSkippedForSize,
  generateThumbnails,
  thumbnailPath,
  type ThumbnailTarget,
} from './thumbnails/generate.js';
import { moveOldThumbnails, type KnownFile } from './thumbnails/moveOld.js';

export interface ServerOptions {
  /** The library database. The server closes it when the server closes. */
  db: Db;
  logger?: boolean;
  /**
   * For tests of other features only: skips the owner login so requests can
   * change things. Never set by the real server.
   */
  openForTests?: boolean;
  /** Folder with the sample models. Without it there are no samples. */
  samplesDir?: string;
  /** Folder with the built web UI. It is served at / if the folder exists. */
  webDir?: string;
  /**
   * Watch the folders that have auto-scan on, and scan them when they change.
   * Off by default, so tests and tools that just use the API start no watchers.
   */
  watch?: boolean;
  /** How long to wait after the last change before an automatic scan. Default 2000. */
  autoScanDelayMs?: number;
  /** Changes inside this folder never cause a scan. Use Layerloft's own data folder. */
  ignoreChangesIn?: string;
  /** The biggest piece of a zip that is served. Default 200 MB. */
  maxPartBytes?: number;
  /**
   * Where thumbnails were kept before they moved into the folder of each
   * file (`filesDir`), all in one flat folder. Thumbnails of models in the
   * library are moved into the new layout, and the folder is removed when
   * it is empty.
   */
  oldThumbnailsDir?: string;
  /**
   * The biggest model that gets a drawn thumbnail, for tests. Without it the
   * limit in Settings is used (50 MB unless the person changed it).
   */
  thumbnailMaxBytes?: number;
  /**
   * Where Layerloft keeps what it makes for each file, outside the model
   * folders, in a folder for each file (see `thumbnailFolder` and
   * `cachedPicturePath`): its thumbnail, which is drawn after each scan, and
   * the project pictures from 3MF files, kept after they are first shown.
   * Without it there are no thumbnails, and pictures are unpacked again every
   * time.
   */
  filesDir?: string;
}

function normalizeExtensions(extensions: readonly string[]): string[] {
  const normalized = extensions.map((extension) => {
    const lower = extension.toLowerCase();
    return lower.startsWith('.') ? lower : `.${lower}`;
  });
  return [...new Set(normalized)];
}

export function buildServer(options: ServerOptions): FastifyInstance {
  const { db } = options;
  const app = Fastify({
    logger: options.logger ?? false,
    // By default Fastify silently drops unknown fields instead of rejecting
    // them, so a typo like "recursve" would be ignored. Reject them instead.
    ajv: { customOptions: { removeAdditional: false } },
  });
  registerAuth(app, db, undefined, options.openForTests === true);
  let scanning = false;
  // The samples never change while the server runs, so look at them once.
  let samples: Promise<Model[]> | undefined;
  const sampleList = (): Promise<Model[]> => {
    if (options.samplesDir === undefined) {
      return Promise.resolve([]);
    }
    samples ??= listSamples(options.samplesDir);
    return samples;
  };

  app.addHook('onReady', async () => {
    // Models scanned before, and the samples, may have no thumbnail yet.
    void drawThumbnails();
    void readFileInfo();
  });

  app.addHook('onClose', async () => {
    db.close();
  });

  const autoScanDelayMs = options.autoScanDelayMs ?? 2000;
  const eventClients = new Set<ServerResponse>();
  let autoScanTimer: NodeJS.Timeout | undefined;
  let rescanWanted = false;
  let closing = false;

  /** Tells every open page that the library or the folder list changed. */
  function notifyChanged(): void {
    for (const client of eventClients) {
      client.write(`event: ${LIBRARY_CHANGED_EVENT}\ndata: {}\n\n`);
    }
  }

  // Where the running scan is, or null when no scan runs.
  let scanProgress: ScanProgress | null = null;
  let progressSentAt = 0;

  function writeProgress(client: ServerResponse): void {
    const event: ScanProgressEvent = { scanning: scanProgress !== null, progress: scanProgress };
    client.write(`event: ${SCAN_PROGRESS_EVENT}\ndata: ${JSON.stringify(event)}\n\n`);
  }

  /** Tells every open page where the scan is. Small steps are sent at most 5 times a second. */
  function sendProgress(always: boolean): void {
    const time = Date.now();
    if (!always && time - progressSentAt < 200) {
      return;
    }
    progressSentAt = time;
    for (const client of eventClients) {
      writeProgress(client);
    }
  }

  /** Scans the library, and tells the open pages how it goes. */
  async function scanWithProgress(): Promise<ScanSummary> {
    scanProgress = { phase: 'finding', done: 0, total: null, current: null };
    sendProgress(true);
    try {
      return await scanLibrary(db, {
        onProgress: (progress) => {
          const newPhase = scanProgress?.phase !== progress.phase;
          scanProgress = progress;
          sendProgress(newPhase);
        },
      });
    } finally {
      scanProgress = null;
      sendProgress(true);
    }
  }

  function scanChangedSomething(summary: ScanSummary): boolean {
    const { added, updated, moved, restored, markedMissing } = summary;
    return added + updated + moved + restored + markedMissing > 0;
  }

  /** Scans soon, once changes settle. A burst of changes causes one scan. */
  function scheduleAutoScan(): void {
    if (closing) {
      return;
    }
    clearTimeout(autoScanTimer);
    autoScanTimer = setTimeout(() => void runAutoScan(), autoScanDelayMs);
  }

  function scanFinished(): void {
    scanning = false;
    rescans.scanFinished();
    if (rescanWanted) {
      // Something changed while the scan was running. Scan again.
      rescanWanted = false;
      scheduleAutoScan();
    }
  }

  let drawingThumbnails = false;
  let drawAgain = false;

  /** Draws the thumbnails that are missing, in the background. One run at a time. */
  async function drawThumbnails(): Promise<void> {
    const dir = options.filesDir;
    if (dir === undefined || closing) {
      return;
    }
    if (drawingThumbnails) {
      drawAgain = true;
      return;
    }
    drawingThumbnails = true;
    try {
      // Before drawing, so a thumbnail that was already drawn is not drawn again. This
      // runs every time, because the library may not be in the database yet at startup,
      // and it costs nothing once the old folder is gone.
      if (options.oldThumbnailsDir !== undefined) {
        const oldDir = options.oldThumbnailsDir;
        const known: KnownFile[] = [];
        for (const model of listModels(db)) {
          known.push(...model.files);
        }
        for (const sample of await sampleList()) {
          known.push(...sample.files);
        }
        if ((await moveOldThumbnails(oldDir, dir, known)) > 0) {
          notifyChanged();
        }
      }
      do {
        drawAgain = false;
        const targets: ThumbnailTarget[] = [];
        for (const model of listModels(db, 'present')) {
          const [file] = model.files;
          if (file !== undefined && file.status === 'present') {
            targets.push({ hash: file.hash, path: file.path, name: file.name, parts: file.parts });
          }
        }
        for (const sample of await sampleList()) {
          const [file] = sample.files;
          if (file !== undefined) {
            targets.push({ hash: file.hash, path: file.path, name: file.name, parts: file.parts });
          }
        }
        const summary = await generateThumbnails(dir, targets, {
          maxBytes: options.thumbnailMaxBytes ?? getServerSettings(db).thumbnailMaxMb * 1024 * 1024,
          onError: (message) => app.log.warn(message),
        });
        if (summary.created > 0) {
          // Open pages try the pictures that were not there yet again.
          notifyChanged();
        }
      } while (drawAgain && !closing);
    } catch (error) {
      app.log.error(error, 'Drawing thumbnails failed');
    } finally {
      drawingThumbnails = false;
    }
  }

  let readingInfo = false;
  let readInfoAgain = false;

  /**
   * Reads what each new or changed 3MF says about itself and keeps it in the
   * database, in the background. One run at a time. A file that cannot be
   * read is remembered as such, so it is not tried again on every scan.
   */
  async function readFileInfo(): Promise<void> {
    if (closing) {
      return;
    }
    if (readingInfo) {
      readInfoAgain = true;
      return;
    }
    readingInfo = true;
    try {
      do {
        readInfoAgain = false;
        let saved = false;
        for (const file of listFilesToRead(db)) {
          if (closing) {
            break;
          }
          let contents: ThreeMfContents | null = null;
          try {
            contents = await readThreeMfContents(file.path);
          } catch (error) {
            app.log.warn(`Cannot read the information in ${file.path}: ${String(error)}`);
          }
          // The file may have changed or gone while it was read. A newer scan reads it again.
          if (closing || getFileRecord(db, file.id)?.hash !== file.hash) {
            continue;
          }
          saveFileInfo(db, file, contents, new Date());
          saved = true;
        }
        // The 3MF files inside zips, unpacked in memory one at a time.
        for (const part of listPartsToRead(db)) {
          if (closing) {
            break;
          }
          let contents: ThreeMfContents | null = null;
          if (part.size <= MAX_NESTED_THREE_MF_BYTES) {
            try {
              const data = await readZipModelEntry(
                part.zipPath,
                part.name,
                MAX_NESTED_THREE_MF_BYTES,
              );
              contents = await readThreeMfContents(data);
            } catch (error) {
              app.log.warn(
                `Cannot read the information in ${part.name} in ${part.zipPath}: ${String(error)}`,
              );
            }
          }
          // The zip may have changed or gone while the piece was read. A newer scan reads it again.
          const record = getPartRecord(db, part.id);
          if (closing || record === null || getFileRecord(db, record.fileId)?.hash !== part.hash) {
            continue;
          }
          savePartInfo(db, part, contents, new Date());
          saved = true;
        }
        if (saved) {
          // Open pages ask for the information of the file again.
          notifyChanged();
        }
      } while (readInfoAgain && !closing);
    } catch (error) {
      app.log.error(error, 'Reading 3MF information failed');
    } finally {
      readingInfo = false;
    }
  }

  async function runAutoScan(): Promise<void> {
    if (scanning) {
      rescanWanted = true;
      return;
    }
    scanning = true;
    try {
      const summary = await scanWithProgress();
      for (const message of summary.errors) {
        app.log.warn(message);
      }
      if (scanChangedSomething(summary)) {
        notifyChanged();
      }
      void drawThumbnails();
      void readFileInfo();
    } catch (error) {
      app.log.error(error, 'The automatic scan failed');
    } finally {
      scanFinished();
    }
  }

  /** A scheduled scan. If a scan is already running, that one covers it. */
  async function runScheduledScan(): Promise<void> {
    if (!scanning) {
      await runAutoScan();
    }
  }

  const rescans = new RescanSchedule(db, runScheduledScan, Date.now, (error) =>
    app.log.error(error, 'The scheduled scan failed'),
  );

  const watchers = new FolderWatchers(db, scheduleAutoScan, options.ignoreChangesIn);

  function syncSchedule(): void {
    if (options.watch === true) {
      rescans.sync();
    }
  }

  function syncWatchers(): void {
    if (options.watch === true) {
      watchers.sync();
    }
  }

  function folderSummaries(): FolderSummary[] {
    return listFolderSummaries(db).map((folder) => {
      const status = watchers.status(folder.id);
      return {
        ...folder,
        watching: status.watching,
        watchError: status.error,
        nextRescanAt: rescans.nextRescanAt(folder.id),
      };
    });
  }

  app.addHook('onClose', async () => {
    // Registered after the database hook, so it runs first.
    closing = true;
    clearTimeout(autoScanTimer);
    rescans.close();
    watchers.close();
    for (const client of eventClients) {
      client.end();
    }
    eventClients.clear();
  });

  if (options.watch === true) {
    app.addHook('onReady', async () => {
      rescans.sync();
      watchers.sync();
      // Catch up on whatever changed while the server was not running.
      if (listFolders(db).some((folder) => folder.autoScan)) {
        scheduleAutoScan();
      }
    });
  }

  // A page keeps this stream open and reloads when the library changes.
  app.get('/api/events', (request, reply) => {
    reply.hijack();
    const response = reply.raw;
    response.writeHead(200, {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache',
      Connection: 'keep-alive',
    });
    response.write(': connected\n\n');
    if (scanProgress !== null) {
      // A page opened while a scan runs shows it right away.
      writeProgress(response);
    }
    eventClients.add(response);
    const keepAlive = setInterval(() => response.write(': keep-alive\n\n'), 25_000);
    request.raw.on('close', () => {
      clearInterval(keepAlive);
      eventClients.delete(response);
    });
  });

  app.get('/api/health', async (): Promise<HealthResponse> => {
    return { status: 'ok', name: APP_NAME };
  });

  app.get('/api/folders', async (): Promise<FoldersResponse> => {
    return { folders: folderSummaries() };
  });

  app.post<{ Body: AddFolderRequest }>(
    '/api/folders',
    {
      schema: {
        body: {
          type: 'object',
          required: ['path'],
          additionalProperties: false,
          properties: {
            path: { type: 'string', minLength: 1 },
            recursive: { type: 'boolean' },
            autoScan: { type: 'boolean' },
            extensions: {
              type: 'array',
              minItems: 1,
              maxItems: 50,
              items: { type: 'string', pattern: '^\\.?[A-Za-z0-9]{1,16}$' },
            },
          },
        },
      },
    },
    async (request, reply) => {
      const { path: requestedPath, recursive = true, autoScan = true, extensions } = request.body;

      if (!path.isAbsolute(requestedPath)) {
        return reply.code(400).send({ error: 'path must be an absolute path' });
      }
      const folderPath = path.resolve(requestedPath);

      const stats = await stat(folderPath).catch(() => null);
      if (stats === null || !stats.isDirectory()) {
        return reply.code(400).send({ error: 'path is not a folder that the server can read' });
      }

      try {
        const folder = addFolder(
          db,
          {
            path: folderPath,
            recursive,
            extensions: normalizeExtensions(extensions ?? DEFAULT_FOLDER_EXTENSIONS),
            autoScan,
          },
          new Date(),
        );
        syncWatchers();
        if (autoScan && options.watch === true) {
          scheduleAutoScan();
        }
        notifyChanged();
        return reply.code(201).send(folder);
      } catch (error) {
        if ((error as { code?: string }).code === 'SQLITE_CONSTRAINT_UNIQUE') {
          return reply.code(409).send({ error: 'this folder is already in the library' });
        }
        throw error;
      }
    },
  );

  app.delete<{ Params: { id: number } }>(
    '/api/folders/:id',
    {
      schema: {
        params: {
          type: 'object',
          required: ['id'],
          properties: { id: { type: 'integer', minimum: 1 } },
        },
      },
    },
    async (request, reply): Promise<RemoveFolderResponse | void> => {
      const result = removeFolder(db, request.params.id);
      if (result === null) {
        return reply.code(404).send({ error: 'there is no watched folder with this id' });
      }
      syncWatchers();
      syncSchedule();
      notifyChanged();
      return result;
    },
  );

  app.patch<{ Params: { id: number }; Body: UpdateFolderRequest }>(
    '/api/folders/:id',
    {
      schema: {
        params: {
          type: 'object',
          required: ['id'],
          properties: { id: { type: 'integer', minimum: 1 } },
        },
        body: {
          type: 'object',
          minProperties: 1,
          additionalProperties: false,
          properties: {
            autoScan: { type: 'boolean' },
            rescanMinutes: { type: ['integer', 'null'], enum: [...RESCAN_MINUTES_CHOICES, null] },
            recursive: { type: 'boolean' },
            dryRun: { type: 'boolean' },
            extensions: {
              type: 'array',
              minItems: 1,
              maxItems: 50,
              items: { type: 'string', pattern: '^\\.?[A-Za-z0-9]{1,16}$' },
            },
          },
        },
      },
    },
    async (request, reply): Promise<UpdateFolderResponse | void> => {
      const { autoScan, rescanMinutes, recursive, extensions, dryRun = false } = request.body;
      const result = updateFolder(
        db,
        request.params.id,
        {
          ...(autoScan === undefined ? {} : { autoScan }),
          ...(rescanMinutes === undefined ? {} : { rescanMinutes }),
          ...(recursive === undefined ? {} : { recursive }),
          ...(extensions === undefined ? {} : { extensions: normalizeExtensions(extensions) }),
        },
        dryRun,
      );
      if (result === null) {
        return reply.code(404).send({ error: 'there is no watched folder with this id' });
      }
      if (!dryRun) {
        syncWatchers();
        syncSchedule();
        if (result.folder.autoScan && options.watch === true) {
          // Catch up on whatever changed while auto-scan was off, or under the new options.
          scheduleAutoScan();
        }
        notifyChanged();
      }
      const summary = folderSummaries().find((candidate) => candidate.id === result.folder.id);
      if (summary === undefined) {
        return reply.code(404).send({ error: 'there is no watched folder with this id' });
      }
      return { ...summary, removedModels: result.removedModels };
    },
  );

  // Lists the sub-folders of a folder on the server, so the UI can offer a
  // folder picker. It only reads directory names, never files.
  app.get<{ Querystring: { path?: string } }>(
    '/api/browse',
    {
      schema: {
        querystring: {
          type: 'object',
          additionalProperties: false,
          properties: { path: { type: 'string', minLength: 1 } },
        },
      },
    },
    async (request, reply): Promise<BrowseResponse | void> => {
      const requested = request.query.path ?? os.homedir();
      if (!path.isAbsolute(requested)) {
        return reply.code(400).send({ error: 'path must be an absolute path' });
      }
      const folderPath = path.resolve(requested);

      const stats = await stat(folderPath).catch(() => null);
      if (stats === null || !stats.isDirectory()) {
        return reply.code(400).send({ error: 'path is not a folder that the server can read' });
      }

      let entries;
      try {
        entries = await readdir(folderPath, { withFileTypes: true });
      } catch {
        return reply.code(400).send({ error: 'path is not a folder that the server can read' });
      }
      const folders = entries
        .filter((entry) => entry.isDirectory() && !entry.name.startsWith('.'))
        .map((entry) => entry.name)
        .sort((a, b) => a.localeCompare(b, undefined, { sensitivity: 'base' }));
      const parent = path.dirname(folderPath);
      return { path: folderPath, parent: parent === folderPath ? null : parent, folders };
    },
  );

  const tagNameBody = {
    type: 'object',
    required: ['name'],
    additionalProperties: false,
    properties: { name: { type: 'string', maxLength: 200 } },
  };
  const idParam = { type: 'integer' };

  function tagFailure(reply: FastifyReply, error: TagError) {
    if (error === 'invalid') {
      return reply.code(400).send({
        error: `a tag name is 1 to ${MAX_TAG_NAME_LENGTH} characters, with no line breaks`,
      });
    }
    if (error === 'taken') {
      return reply.code(409).send({ error: 'there is already a tag with this name' });
    }
    return reply.code(404).send({ error: 'there is no such tag or model in the library' });
  }

  app.get('/api/settings', async (): Promise<SettingsResponse> => ({
    settings: getServerSettings(db),
  }));

  app.put<{ Body: { thumbnailMaxMb: unknown } }>(
    '/api/settings',
    {
      schema: {
        body: {
          type: 'object',
          required: ['thumbnailMaxMb'],
          additionalProperties: false,
          properties: { thumbnailMaxMb: {} },
        },
      },
    },
    async (request, reply): Promise<SettingsResponse | void> => {
      const thumbnailMaxMb = validThumbnailMaxMb(request.body.thumbnailMaxMb);
      if (thumbnailMaxMb === null) {
        return reply.code(400).send({
          error: `the thumbnail size limit is a whole number of MB from ${MIN_THUMBNAIL_MAX_MB} to ${MAX_THUMBNAIL_MAX_MB}`,
        });
      }
      const before = getServerSettings(db);
      const settings = { ...before, thumbnailMaxMb };
      saveServerSettings(db, settings);
      if (thumbnailMaxMb <= before.thumbnailMaxMb) {
        // A smaller limit keeps the thumbnails that are there.
        return { settings };
      }
      // Models that were too big before are drawn now. The answer says how many,
      // so the page does not promise thumbnails when none were skipped.
      let drawing = 0;
      if (options.filesDir !== undefined) {
        const targets: (ThumbnailTarget & { size: number })[] = [];
        for (const model of [...listModels(db, 'present'), ...(await sampleList())]) {
          const [file] = model.files;
          if (file !== undefined && file.status === 'present') {
            targets.push({ ...file, size: file.size });
          }
        }
        drawing = await countSkippedForSize(
          options.filesDir,
          targets,
          before.thumbnailMaxMb * 1024 * 1024,
          thumbnailMaxMb * 1024 * 1024,
        );
      }
      void drawThumbnails();
      return { settings, drawing };
    },
  );

  app.get('/api/tags', async (): Promise<TagsResponse> => ({ tags: listTags(db) }));

  app.post<{ Body: TagNameRequest }>(
    '/api/tags',
    { schema: { body: tagNameBody } },
    async (request, reply) => {
      const result = createTag(db, request.body.name, new Date());
      if (typeof result === 'string') {
        return tagFailure(reply, result);
      }
      notifyChanged();
      return reply.code(201).send(result);
    },
  );

  app.patch<{ Params: { id: number }; Body: TagNameRequest }>(
    '/api/tags/:id',
    {
      schema: {
        params: { type: 'object', required: ['id'], properties: { id: idParam } },
        body: tagNameBody,
      },
    },
    async (request, reply) => {
      const result = renameTag(db, request.params.id, request.body.name);
      if (typeof result === 'string') {
        return tagFailure(reply, result);
      }
      notifyChanged();
      return result;
    },
  );

  app.delete<{ Params: { id: number } }>(
    '/api/tags/:id',
    { schema: { params: { type: 'object', required: ['id'], properties: { id: idParam } } } },
    async (request, reply): Promise<RemoveTagResponse | void> => {
      const modelCount = deleteTag(db, request.params.id);
      if (modelCount === null) {
        return tagFailure(reply, 'missing');
      }
      notifyChanged();
      return { modelCount };
    },
  );

  /** Puts a tag on a model, making the tag if it is new. Only models of the library can be tagged, not samples. */
  app.post<{ Params: { id: number }; Body: TagNameRequest }>(
    '/api/models/:id/tags',
    {
      schema: {
        params: { type: 'object', required: ['id'], properties: { id: idParam } },
        body: tagNameBody,
      },
    },
    async (request, reply): Promise<ModelTagsResponse | void> => {
      const result = addTagToModel(db, request.params.id, request.body.name, new Date());
      if (typeof result === 'string') {
        return tagFailure(reply, result);
      }
      notifyChanged();
      return { tags: result };
    },
  );

  app.delete<{ Params: { id: number; tagId: number } }>(
    '/api/models/:id/tags/:tagId',
    {
      schema: {
        params: {
          type: 'object',
          required: ['id', 'tagId'],
          properties: { id: idParam, tagId: idParam },
        },
      },
    },
    async (request, reply): Promise<ModelTagsResponse | void> => {
      const result = removeTagFromModel(db, request.params.id, request.params.tagId);
      if (typeof result === 'string') {
        return tagFailure(reply, result);
      }
      notifyChanged();
      return { tags: result };
    },
  );

  const notesBody = {
    type: 'object',
    required: ['notes'],
    additionalProperties: false,
    // Longer than the limit is refused by cleanNotes, with a clearer message.
    properties: { notes: { type: 'string', maxLength: MAX_NOTES_LENGTH * 4 } },
  };

  function notesFailure(reply: FastifyReply, error: NotesError) {
    if (error === 'invalid') {
      return reply.code(400).send({
        error: `a note is at most ${MAX_NOTES_LENGTH} characters, with no control characters`,
      });
    }
    return reply.code(404).send({ error: 'there is no such model in the library' });
  }

  /** Every note, so the library can search them in the browser. Takes no input. */
  app.get('/api/notes', async (): Promise<AllNotesResponse> => ({ notes: listNotes(db) }));

  /** The note of a model in the library, for its page. Samples have none. */
  app.get<{ Params: { id: number } }>(
    '/api/models/:id/notes',
    { schema: { params: { type: 'object', required: ['id'], properties: { id: idParam } } } },
    async (request, reply): Promise<NotesResponse | void> => {
      const result = getNotes(db, request.params.id);
      return result === 'missing' ? notesFailure(reply, result) : { notes: result };
    },
  );

  /** Saves the note of a model, replacing the old one. An empty note removes it. */
  app.put<{ Params: { id: number }; Body: SetNotesRequest }>(
    '/api/models/:id/notes',
    {
      schema: {
        params: { type: 'object', required: ['id'], properties: { id: idParam } },
        body: notesBody,
      },
    },
    async (request, reply): Promise<NotesResponse | void> => {
      const result = setNotes(db, request.params.id, request.body.notes);
      if (result === 'invalid' || result === 'missing') {
        return notesFailure(reply, result);
      }
      notifyChanged();
      return { notes: result };
    },
  );

  app.get<{ Querystring: { status?: ModelStatus } }>(
    '/api/models',
    {
      schema: {
        querystring: {
          type: 'object',
          additionalProperties: false,
          properties: { status: { type: 'string', enum: ['present', 'missing'] } },
        },
      },
    },
    async (request): Promise<ModelsResponse> => {
      return { models: listModels(db, request.query.status) };
    },
  );

  /**
   * Where a file of the library is, if it may be served: the library knows it,
   * it is present, and it is in a watched folder. Sample files have negative ids.
   */
  async function servableFilePath(id: number): Promise<string | undefined> {
    if (id < 0) {
      if (options.samplesDir === undefined) {
        return undefined;
      }
      samples ??= listSamples(options.samplesDir);
      for (const model of await samples) {
        const found = model.files.find((file) => file.id === id);
        if (found !== undefined) {
          return found.path;
        }
      }
      return undefined;
    }
    const record = getFileRecord(db, id);
    if (record === null || record.status !== 'present') {
      return undefined;
    }
    return listFolders(db).some((folder) => folderCovers(folder, record.path))
      ? record.path
      : undefined;
  }

  /** The size of a real file. A missing file, a symbolic link, or a folder gives null. */
  async function regularFileSize(filePath: string): Promise<number | null> {
    try {
      const info = await lstat(filePath);
      return info.isFile() ? info.size : null;
    } catch {
      return null;
    }
  }

  const contentParams = {
    schema: {
      params: {
        type: 'object',
        required: ['id'],
        properties: { id: { type: 'integer' } },
      },
    },
  };

  /**
   * The bytes of one model file, for the viewer in the browser. Only a file id
   * that the library knows is served, never a path from the request, and only
   * while the file is still where the scan found it. The file is only read.
   */
  app.get<{ Params: { id: number } }>(
    '/api/files/:id/content',
    contentParams,
    async (request, reply) => {
      const filePath = await servableFilePath(request.params.id);
      if (filePath === undefined) {
        return reply.code(404).send({ error: 'that file is not in the library' });
      }
      // A symbolic link, or something that is not a file, is never served.
      const size = await regularFileSize(filePath);
      if (size === null) {
        return reply.code(404).send({ error: 'the file is no longer there' });
      }

      return reply
        .header('Content-Type', 'application/octet-stream')
        .header('Content-Length', size)
        .header('X-Content-Type-Options', 'nosniff')
        .header('Cache-Control', 'no-cache')
        .send(createReadStream(filePath));
    },
  );

  /**
   * What G-code files said about their print, by file hash, so a page that is
   * opened again does not read the file again. Kept small: the oldest go first.
   */
  const gcodeInfoCache = new Map<string, Promise<GcodeInfo | null>>();
  const GCODE_INFO_CACHE_SIZE = 500;

  /**
   * What the slicer wrote about the print in a G-code file: the program, the
   * print time, the filament used, and the layer height. Only the start and the
   * end of the file are read, and only a file id the library knows is read.
   * `info` is null for a file that is not G-code.
   */
  app.get<{ Params: { id: number } }>(
    '/api/files/:id/gcode',
    contentParams,
    async (request, reply): Promise<GcodeInfoResponse | void> => {
      const { id } = request.params;
      const located = await locateInfoFile(id);
      if (located === undefined) {
        return reply.code(404).send({ error: 'that file is not in the library' });
      }
      if (!isGcodeName(located.path) || (await regularFileSize(located.path)) === null) {
        return { info: null };
      }
      let info = gcodeInfoCache.get(located.hash);
      if (info === undefined) {
        info = readGcodeInfo(located.path).catch((error: unknown) => {
          app.log.warn(`Cannot read the G-code information in ${located.path}: ${String(error)}`);
          gcodeInfoCache.delete(located.hash);
          return null;
        });
        gcodeInfoCache.set(located.hash, info);
        if (gcodeInfoCache.size > GCODE_INFO_CACHE_SIZE) {
          const oldest = gcodeInfoCache.keys().next().value;
          if (oldest !== undefined) {
            gcodeInfoCache.delete(oldest);
          }
        }
      }
      return { info: await info };
    },
  );

  /** The zip and the name of the piece in it for a piece id, from the library or from the samples. */
  async function locatePart(id: number): Promise<{ fileId: number; name: string } | undefined> {
    let located: { fileId: number; name: string } | undefined;
    if (id < 0) {
      if (options.samplesDir !== undefined) {
        samples ??= listSamples(options.samplesDir);
        for (const model of await samples) {
          for (const file of model.files) {
            const part = file.parts.find((candidate) => candidate.id === id);
            if (part !== undefined) {
              located = { fileId: file.id, name: part.name };
            }
          }
        }
      }
    } else {
      const part = getPartRecord(db, id);
      if (part !== null) {
        located = { fileId: part.fileId, name: part.name };
      }
    }
    return located;
  }

  /**
   * One model file inside a zip, unpacked, for the viewer. The part is found by
   * its id, so the request never names a zip entry. Only that entry is
   * unpacked, in memory, and nothing is written to disk.
   */
  app.get<{ Params: { id: number } }>(
    '/api/parts/:id/content',
    contentParams,
    async (request, reply) => {
      const located = await locatePart(request.params.id);
      if (located === undefined) {
        return reply.code(404).send({ error: 'that piece is not in the library' });
      }

      const zipPath = await servableFilePath(located.fileId);
      if (zipPath === undefined || (await regularFileSize(zipPath)) === null) {
        return reply.code(404).send({ error: 'the zip is no longer there' });
      }

      try {
        const entry = await openZipModelEntry(
          zipPath,
          located.name,
          options.maxPartBytes ?? MAX_PART_BYTES,
        );
        return reply
          .header('Content-Type', 'application/octet-stream')
          .header('Content-Length', entry.size)
          .header('X-Content-Type-Options', 'nosniff')
          .header('Cache-Control', 'no-cache')
          .send(entry.stream);
      } catch (error) {
        if (error instanceof ZipEntryError) {
          const status = { missing: 404, 'too-big': 413, unsupported: 422 }[error.reason];
          return reply.code(status).send({ error: error.message });
        }
        return reply.code(422).send({ error: 'the zip could not be read' });
      }
    },
  );

  function sendMaterials(reply: FastifyReply, text: string) {
    if (text === '') {
      return reply.code(404).send({ error: 'no materials' });
    }
    return reply.type('text/plain; charset=utf-8').send(text);
  }

  /**
   * The material library (`.mtl`) of an OBJ, for the viewer, so it can show the
   * colors of the model. It is found next to the OBJ, only by the file name
   * the OBJ asks for, never by a path, and is only read. 404 if there is none.
   */
  app.get<{ Params: { id: number } }>(
    '/api/files/:id/materials',
    contentParams,
    async (request, reply) => {
      const filePath = await servableFilePath(request.params.id);
      if (
        filePath === undefined ||
        path.extname(filePath).toLowerCase() !== '.obj' ||
        (await regularFileSize(filePath)) === null
      ) {
        return reply.code(404).send({ error: 'no materials' });
      }
      const text = await loadMaterials(await readHeadOfFile(filePath), siblingReader(filePath));
      return sendMaterials(reply, text);
    },
  );

  /** The same for an OBJ inside a zip, found in the same zip. */
  app.get<{ Params: { id: number } }>(
    '/api/parts/:id/materials',
    contentParams,
    async (request, reply) => {
      const located = await locatePart(request.params.id);
      const zipPath = located === undefined ? undefined : await servableFilePath(located.fileId);
      if (
        located === undefined ||
        zipPath === undefined ||
        path.extname(located.name).toLowerCase() !== '.obj' ||
        (await regularFileSize(zipPath)) === null
      ) {
        return reply.code(404).send({ error: 'no materials' });
      }
      try {
        const head = await readHeadOfZipEntry(zipPath, located.name);
        return sendMaterials(reply, await loadMaterials(head, zipReader(zipPath, located.name)));
      } catch {
        return reply.code(404).send({ error: 'no materials' });
      }
    },
  );

  /** What a sample 3MF says about itself. Samples never change while the server runs, so it is read once. */
  const sampleContents = new Map<number, Promise<ThreeMfContents | null>>();
  function contentsOfSample(fileId: number, filePath: string): Promise<ThreeMfContents | null> {
    let contents = sampleContents.get(fileId);
    if (contents === undefined) {
      contents = readThreeMfContents(filePath).catch(() => null);
      sampleContents.set(fileId, contents);
    }
    return contents;
  }

  /** What a sample 3MF inside a sample zip says about itself, read once like `contentsOfSample`. */
  const samplePartContents = new Map<number, Promise<ThreeMfContents | null>>();
  function contentsOfSamplePart(
    partId: number,
    zipPath: string,
    name: string,
  ): Promise<ThreeMfContents | null> {
    let contents = samplePartContents.get(partId);
    if (contents === undefined) {
      contents = readZipModelEntry(zipPath, name, MAX_NESTED_THREE_MF_BYTES)
        .then((data) => readThreeMfContents(data))
        .catch(() => null);
      samplePartContents.set(partId, contents);
    }
    return contents;
  }

  /** The answer of the info endpoints for what was read, with no picture bytes in it. */
  function infoResponseOf(contents: ThreeMfContents | null): FileInfoResponse {
    return {
      info: contents?.info ?? null,
      pictures: (contents?.pictures ?? []).map((picture, index) => ({
        index,
        name: picture.name.slice(picture.name.lastIndexOf('/') + 1),
        size: picture.size,
      })),
    };
  }

  /** Sends a picture that was unpacked from a 3MF. */
  function sendPicture(reply: FastifyReply, entryName: string, data: Buffer) {
    return reply
      .header('Content-Type', pictureContentType(entryName) ?? 'application/octet-stream')
      .header('X-Content-Type-Options', 'nosniff')
      .header('Content-Security-Policy', "default-src 'none'; sandbox")
      .header('Cache-Control', 'no-cache')
      .send(data);
  }

  /** The 3MF file of a library or sample file id, with its hash, and its size if it is in the library. */
  async function locateInfoFile(
    id: number,
  ): Promise<{ path: string; hash: string; size: number | undefined } | undefined> {
    const filePath = await servableFilePath(id);
    if (filePath === undefined) {
      return undefined;
    }
    if (id < 0) {
      const sample = (await sampleList())
        .flatMap((model) => model.files)
        .find((file) => file.id === id);
      return sample === undefined
        ? undefined
        : { path: filePath, hash: sample.hash, size: undefined };
    }
    const record = getFileRecord(db, id);
    return record === null ? undefined : { path: filePath, hash: record.hash, size: record.size };
  }

  /**
   * What a 3MF says about itself and which pictures are stored in its project,
   * read from the database where the scan keeps it. No picture bytes are in the
   * answer: each is loaded from `/api/files/:id/pictures/:index`.
   */
  app.get<{ Params: { id: number } }>(
    '/api/files/:id/info',
    contentParams,
    async (request, reply): Promise<FileInfoResponse | void> => {
      const { id } = request.params;
      if (id < 0) {
        const file = (await sampleList()).flatMap((model) => model.files).find((f) => f.id === id);
        if (file === undefined) {
          return reply.code(404).send({ error: 'that file is not in the library' });
        }
        const contents = file.name.toLowerCase().endsWith('.3mf')
          ? await contentsOfSample(id, file.path)
          : null;
        return infoResponseOf(contents);
      }
      if (getFileRecord(db, id) === null) {
        return reply.code(404).send({ error: 'that file is not in the library' });
      }
      return getFileInfo(db, id);
    },
  );

  /**
   * One picture stored in a 3MF's project. The picture is found by the file id
   * and its number in the list, never by a name from the request. It is
   * unpacked from the 3MF the first time and kept in the picture cache, outside
   * the model folders, so later requests do not open the 3MF again. The 3MF is
   * only read.
   */
  app.get<{ Params: { id: number; index: number } }>(
    '/api/files/:id/pictures/:index',
    {
      schema: {
        params: {
          type: 'object',
          required: ['id', 'index'],
          properties: { id: { type: 'integer' }, index: { type: 'integer', minimum: 0 } },
        },
      },
    },
    async (request, reply) => {
      const { id, index } = request.params;
      const located = await locateInfoFile(id);
      if (located === undefined) {
        return reply.code(404).send({ error: 'that file is not in the library' });
      }
      const entryName =
        id < 0
          ? ((await contentsOfSample(id, located.path))?.pictures[index]?.name ?? null)
          : getPictureEntryName(db, id, index);
      if (entryName === null) {
        return reply.code(404).send({ error: 'no such picture' });
      }
      const size = await regularFileSize(located.path);
      if (size === null) {
        return reply.code(404).send({ error: 'the file is no longer there' });
      }

      const cacheFile =
        options.filesDir === undefined
          ? null
          : cachedPicturePath(options.filesDir, located.hash, index, entryName);
      let data = cacheFile === null ? null : await readCachedPicture(cacheFile);
      if (data === null) {
        try {
          data = await readThreeMfPicture(located.path, entryName);
        } catch {
          data = null;
        }
        if (data === null) {
          return reply.code(404).send({ error: 'that picture could not be read' });
        }
        // A file that changed since the scan may hold another picture now. It is not cached.
        if (cacheFile !== null && (located.size === undefined || located.size === size)) {
          await writeCachedPicture(cacheFile, data).catch((error: unknown) =>
            app.log.warn(`Cannot keep a picture in the cache: ${String(error)}`),
          );
        }
      }
      return sendPicture(reply, entryName, data);
    },
  );

  /**
   * What a 3MF inside a zip says about itself, and its project pictures. The
   * same as `/api/files/:id/info`, found by the id of the piece.
   */
  app.get<{ Params: { id: number } }>(
    '/api/parts/:id/info',
    contentParams,
    async (request, reply): Promise<FileInfoResponse | void> => {
      const { id } = request.params;
      const located = await locatePart(id);
      if (located === undefined) {
        return reply.code(404).send({ error: 'that piece is not in the library' });
      }
      if (id >= 0) {
        return getPartInfo(db, id);
      }
      const zipPath = await servableFilePath(located.fileId);
      return zipPath === undefined || !located.name.toLowerCase().endsWith('.3mf')
        ? { info: null, pictures: [] }
        : infoResponseOf(await contentsOfSamplePart(id, zipPath, located.name));
    },
  );

  /**
   * One project picture of a 3MF inside a zip. Found by the id of the piece and
   * the number of the picture. The 3MF is unpacked in memory the first time,
   * and the picture is kept in the picture cache in the folder of the zip.
   */
  app.get<{ Params: { id: number; index: number } }>(
    '/api/parts/:id/pictures/:index',
    {
      schema: {
        params: {
          type: 'object',
          required: ['id', 'index'],
          properties: { id: { type: 'integer' }, index: { type: 'integer', minimum: 0 } },
        },
      },
    },
    async (request, reply) => {
      const { id, index } = request.params;
      const located = await locatePart(id);
      const zip = located === undefined ? undefined : await locateInfoFile(located.fileId);
      if (located === undefined || zip === undefined) {
        return reply.code(404).send({ error: 'that piece is not in the library' });
      }
      const entryName =
        id < 0
          ? ((await contentsOfSamplePart(id, zip.path, located.name))?.pictures[index]?.name ??
            null)
          : getPartPictureEntryName(db, id, index);
      if (entryName === null) {
        return reply.code(404).send({ error: 'no such picture' });
      }
      const size = await regularFileSize(zip.path);
      if (size === null) {
        return reply.code(404).send({ error: 'the zip is no longer there' });
      }

      const cacheFile =
        options.filesDir === undefined
          ? null
          : cachedPartPicturePath(options.filesDir, zip.hash, located.name, index, entryName);
      let data = cacheFile === null ? null : await readCachedPicture(cacheFile);
      if (data === null) {
        try {
          const nested = await readZipModelEntry(zip.path, located.name, MAX_NESTED_THREE_MF_BYTES);
          data = await readThreeMfPicture(nested, entryName);
        } catch {
          data = null;
        }
        if (data === null) {
          return reply.code(404).send({ error: 'that picture could not be read' });
        }
        // A zip that changed since the scan may hold another picture now. It is not cached.
        if (cacheFile !== null && (zip.size === undefined || zip.size === size)) {
          await writeCachedPicture(cacheFile, data).catch((error: unknown) =>
            app.log.warn(`Cannot keep a picture in the cache: ${String(error)}`),
          );
        }
      }
      return sendPicture(reply, entryName, data);
    },
  );

  async function sendThumbnail(key: string, reply: FastifyReply): Promise<FastifyReply> {
    // Only hashes pick the file, so nothing else on disk can be asked for.
    if (!isThumbnailKey(key)) {
      return reply.code(404).send({ error: 'no thumbnail' });
    }
    // A model with no thumbnail, because it is too big or not drawn yet, is
    // answered with No content and not an error, so the browser does not log
    // one. The page shows the cube icon either way.
    const file = options.filesDir === undefined ? null : thumbnailPath(options.filesDir, key);
    if (file === null) {
      return reply.code(204).header('Cache-Control', 'no-cache').send();
    }
    try {
      const data = await readFile(file);
      // Most thumbnails are PNGs. A zip's own picture is kept as it is, so it may be a JPEG or WebP.
      return reply
        .header('Content-Type', pictureType(data) ?? 'image/png')
        .header('X-Content-Type-Options', 'nosniff')
        .header('ETag', `"${key}"`)
        .header('Cache-Control', 'no-cache')
        .send(data);
    } catch {
      return reply.code(204).header('Cache-Control', 'no-cache').send();
    }
  }

  app.get<{ Params: { hash: string } }>(
    '/api/thumbnails/:hash',
    { schema: { params: { type: 'object', properties: { hash: { type: 'string' } } } } },
    (request, reply) => sendThumbnail(request.params.hash, reply),
  );

  // A piece of a zip: the hash of the zip, then the hash of the name of the piece.
  app.get<{ Params: { hash: string; piece: string } }>(
    '/api/thumbnails/:hash/:piece',
    {
      schema: {
        params: {
          type: 'object',
          properties: { hash: { type: 'string' }, piece: { type: 'string' } },
        },
      },
    },
    (request, reply) => sendThumbnail(`${request.params.hash}/${request.params.piece}`, reply),
  );

  app.get('/api/samples', async (): Promise<SamplesResponse> => {
    return { samples: await sampleList() };
  });

  app.post('/api/scan', async (_request, reply): Promise<ScanResponse | void> => {
    if (scanning) {
      return reply.code(409).send({ error: 'a scan is already running' });
    }
    scanning = true;
    try {
      const summary = await scanWithProgress();
      if (scanChangedSomething(summary)) {
        notifyChanged();
      }
      void drawThumbnails();
      void readFileInfo();
      return { summary };
    } finally {
      scanFinished();
    }
  });

  if (options.webDir !== undefined && existsSync(options.webDir)) {
    void app.register(fastifyStatic, { root: options.webDir });
  }

  return app;
}
