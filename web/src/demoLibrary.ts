import {
  cleanNotes,
  cleanTagName,
  DEFAULT_FOLDER_EXTENSIONS,
  DEFAULT_SERVER_SETTINGS,
  validThumbnailMaxMb,
  type BrowseResponse,
  type Folder,
  type FolderSummary,
  type Model,
  type NoteEntry,
  type ScanSummary,
  type ServerSettings,
  type SettingsResponse,
  type Tag,
  type TagSummary,
  type UpdateFolderRequest,
  type UpdateFolderResponse,
} from '@layerloft/shared';

/**
 * The library behind the demo: the same things the Layerloft server keeps
 * (watched folders, models, tags, notes and its settings), in memory only. The
 * sample files stand in for a folder of models on a pretend computer, so the
 * demo works like Layerloft on your own: add and remove folders, scan, change a
 * folder's options, tag models and write notes. Nothing is saved anywhere, so
 * reloading the page starts over.
 */

/** The pretend home folder that browsing starts in. */
export const DEMO_HOME = '/home/demo';
/** The folder that holds the sample files, watched from the start. */
export const DEMO_MODELS_FOLDER = `${DEMO_HOME}/Models`;
/** The zip samples are in a subfolder, so "Include subfolders" changes something. */
export const DEMO_ZIPS_FOLDER = `${DEMO_MODELS_FOLDER}/Zips`;

/** The folders of the pretend computer, each with its subfolders. */
const DEMO_FOLDERS: Record<string, string[]> = {
  '/': ['home'],
  '/home': ['demo'],
  [DEMO_HOME]: ['Downloads', 'Models'],
  [`${DEMO_HOME}/Downloads`]: [],
  [DEMO_MODELS_FOLDER]: ['Zips'],
  [DEMO_ZIPS_FOLDER]: [],
};

/**
 * The tags the demo starts with, and the models that have them.
 * `traffic-cone.obj` and `traffic-cone.stl` stay untagged on purpose, so the
 * Untagged choice has something to show.
 */
const DEMO_TAGS: { name: string; models: string[] }[] = [
  {
    name: 'Traffic cone',
    models: [
      'traffic-cone.3mf',
      'traffic-cone-orca.3mf',
      'traffic-cone-parts.zip',
      'traffic-cone-all-in-one.zip',
      'traffic-cone-materials.obj',
      'traffic-cone-vertex-colors.obj',
    ],
  },
  {
    name: 'Multicolor',
    models: [
      'traffic-cone-vertex-colors.obj',
      'traffic-cone-materials.obj',
      'traffic-cone-orca.3mf',
      'traffic-cone-all-in-one.zip',
    ],
  },
  { name: 'Print-tested', models: ['traffic-cone.3mf', 'traffic-cone-orca.3mf'] },
];

/** Where a sample file is on the pretend computer. */
export function demoPathOf(sample: Model): string {
  const folder = sample.name.toLowerCase().endsWith('.zip') ? DEMO_ZIPS_FOLDER : DEMO_MODELS_FOLDER;
  return `${folder}/${sample.name}`;
}

function parentOf(filePath: string): string {
  const parent = filePath.slice(0, filePath.lastIndexOf('/'));
  return parent === '' ? '/' : parent;
}

function extensionOf(filePath: string): string {
  const name = filePath.slice(filePath.lastIndexOf('/') + 1);
  const dot = name.lastIndexOf('.');
  return dot <= 0 ? '' : name.slice(dot).toLowerCase();
}

/** The same as the server: inside the folder, and directly in it unless subfolders are included. */
function folderCovers(folder: Pick<Folder, 'path' | 'recursive'>, filePath: string): boolean {
  const prefix = folder.path === '/' ? '/' : `${folder.path}/`;
  if (!filePath.startsWith(prefix)) {
    return false;
  }
  return folder.recursive || parentOf(filePath) === folder.path;
}

function folderScans(
  folder: Pick<Folder, 'path' | 'recursive' | 'extensions'>,
  filePath: string,
): boolean {
  return folderCovers(folder, filePath) && folder.extensions.includes(extensionOf(filePath));
}

const EXTENSION = /^\.?[A-Za-z0-9]{1,16}$/;

/** Lowercase with a leading dot, without repeats, like the server. Null if one is not allowed. */
function normalizeExtensions(extensions: readonly string[]): string[] | null {
  if (extensions.length < 1 || extensions.length > 50) {
    return null;
  }
  if (!extensions.every((extension) => EXTENSION.test(extension))) {
    return null;
  }
  const normalized = extensions.map((extension) => {
    const lower = extension.toLowerCase();
    return lower.startsWith('.') ? lower : `.${lower}`;
  });
  return [...new Set(normalized)];
}

/** A clean absolute path without a slash at the end, or null if it isn't absolute. */
function cleanPath(requested: string): string | null {
  if (!requested.startsWith('/')) {
    return null;
  }
  const parts: string[] = [];
  for (const part of requested.split('/')) {
    if (part === '' || part === '.') continue;
    if (part === '..') parts.pop();
    else parts.push(part);
  }
  return `/${parts.join('/')}`;
}

function byName(a: Tag, b: Tag): number {
  return a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }) || a.id - b.id;
}

function sameName(a: string, b: string): boolean {
  return a.toLowerCase() === b.toLowerCase();
}

/** A model of the library, as the server keeps it, without its tags and note. */
type StoredModel = Omit<Model, 'tags' | 'hasNotes'>;

export interface DemoLibrary {
  listModels(): Model[];
  listSamples(): Model[];
  /** The sample file behind a path on the pretend computer, for loading its bytes. */
  sampleFor(filePath: string): Model | undefined;
  scan(): ScanSummary;
  listFolders(): FolderSummary[];
  addFolder(path: string, recursive: boolean): Folder;
  removeFolder(id: number): { removedModels: number };
  browse(path?: string): BrowseResponse;
  setFolderAutoScan(id: number, autoScan: boolean): FolderSummary;
  updateFolder(id: number, changes: UpdateFolderRequest): UpdateFolderResponse;
  listTags(): TagSummary[];
  createTag(name: string): Tag;
  renameTag(id: number, name: string): Tag;
  deleteTag(id: number): { modelCount: number };
  addModelTag(modelId: number, name: string): Tag[];
  removeModelTag(modelId: number, tagId: number): Tag[];
  listNotes(): NoteEntry[];
  getNotes(modelId: number): string;
  setNotes(modelId: number, text: string): string;
  getSettings(): ServerSettings;
  saveSettings(settings: ServerSettings): SettingsResponse;
}

/**
 * A new demo library: one watched folder with the sample files in it, already
 * scanned, and the demo tags on its models. `now` gives the time of a change.
 */
export function createDemoLibrary(
  samples: readonly Model[],
  now: () => Date = () => new Date(),
): DemoLibrary {
  const byPath = new Map(samples.map((sample) => [demoPathOf(sample), sample]));
  let folders: Folder[] = [];
  let models: StoredModel[] = [];
  const tags: Tag[] = [];
  const links = new Map<number, Set<number>>();
  const notes = new Map<number, string>();
  let settings: ServerSettings = { ...DEFAULT_SERVER_SETTINGS };
  // Ids are never used twice, like the server: an old link never opens another model.
  let nextFolderId = 1;
  let nextModelId = 1;
  let nextTagId = 1;

  function findFolder(id: number): Folder {
    const folder = folders.find((candidate) => candidate.id === id);
    if (folder === undefined) {
      throw new Error('that folder is not in the library');
    }
    return folder;
  }

  function findModel(id: number): StoredModel {
    const model = models.find((candidate) => candidate.id === id);
    if (model === undefined) {
      throw new Error('that model is not in the library');
    }
    return model;
  }

  function tagsOf(modelId: number): Tag[] {
    const ids = links.get(modelId) ?? new Set<number>();
    return tags
      .filter((tag) => ids.has(tag.id))
      .map((tag) => ({ ...tag }))
      .sort(byName);
  }

  function withTagsAndNotes(model: StoredModel): Model {
    return { ...model, tags: tagsOf(model.id), hasNotes: notes.has(model.id) };
  }

  function summary(folder: Folder): FolderSummary {
    const inside = models.filter((model) =>
      model.files.some((file) => folderCovers(folder, file.path)),
    );
    return {
      ...folder,
      extensions: [...folder.extensions],
      modelCount: inside.length,
      missingCount: inside.filter((model) => model.status === 'missing').length,
      watching: folder.autoScan,
      watchError: null,
      nextRescanAt: null,
    };
  }

  /** Removes models, with their tags and notes, as the server does. */
  function dropModels(ids: Set<number>): void {
    models = models.filter((model) => !ids.has(model.id));
    for (const id of ids) {
      links.delete(id);
      notes.delete(id);
    }
  }

  /** The models that a folder found and that no folder would scan after the change. */
  function orphans(changed: Folder[]): Set<number> {
    return new Set(
      models
        .filter((model) =>
          model.files.every((file) => !changed.some((folder) => folderScans(folder, file.path))),
        )
        .map((model) => model.id),
    );
  }

  function scan(): ScanSummary {
    const result: ScanSummary = {
      added: 0,
      updated: 0,
      moved: 0,
      restored: 0,
      markedMissing: 0,
      unchanged: 0,
      errors: [],
    };
    const seen = now().toISOString();
    for (const [filePath, sample] of byPath) {
      if (!folders.some((folder) => folderScans(folder, filePath))) {
        continue;
      }
      const known = models.find((model) => model.files.some((file) => file.path === filePath));
      if (known !== undefined) {
        known.lastSeenAt = seen;
        result.unchanged++;
        continue;
      }
      models.push({
        ...sample,
        id: nextModelId++,
        path: filePath,
        source: 'scan',
        firstSeenAt: seen,
        lastSeenAt: seen,
        files: sample.files.map((file) => ({ ...file, path: filePath })),
      });
      result.added++;
    }
    return result;
  }

  function findOrMakeTag(name: string): Tag {
    const cleaned = cleanTagName(name);
    if (cleaned === null) {
      throw new Error('Tag names are 1 to 40 characters, without control characters.');
    }
    const existing = tags.find((tag) => sameName(tag.name, cleaned));
    if (existing !== undefined) {
      return existing;
    }
    const made = { id: nextTagId++, name: cleaned };
    tags.push(made);
    return made;
  }

  const library: DemoLibrary = {
    listModels: () => models.map(withTagsAndNotes),
    // The samples ship with Layerloft. Like on the server, they can't be tagged or have notes.
    listSamples: () => samples.map((sample) => ({ ...sample, tags: [], hasNotes: false })),
    sampleFor: (filePath) => byPath.get(filePath),
    scan,
    listFolders: () => folders.map(summary),
    addFolder: (requested, recursive) => {
      const folderPath = cleanPath(requested);
      if (folderPath === null) {
        throw new Error('path must be an absolute path');
      }
      if (DEMO_FOLDERS[folderPath] === undefined) {
        throw new Error('path is not a folder that the server can read');
      }
      if (folders.some((folder) => folder.path === folderPath)) {
        throw new Error('this folder is already in the library');
      }
      const folder: Folder = {
        id: nextFolderId++,
        path: folderPath,
        recursive,
        extensions: [...DEFAULT_FOLDER_EXTENSIONS],
        autoScan: true,
        rescanMinutes: null,
        createdAt: now().toISOString(),
      };
      folders.push(folder);
      // Auto-scan is on, so the folder is scanned right away, as the server does soon after.
      scan();
      return { ...folder, extensions: [...folder.extensions] };
    },
    removeFolder: (id) => {
      findFolder(id);
      const left = folders.filter((folder) => folder.id !== id);
      const removed = orphans(left);
      folders = left;
      dropModels(removed);
      return { removedModels: removed.size };
    },
    browse: (requested) => {
      const folderPath = requested === undefined ? DEMO_HOME : cleanPath(requested);
      if (folderPath === null) {
        throw new Error('path must be an absolute path');
      }
      const subfolders = DEMO_FOLDERS[folderPath];
      if (subfolders === undefined) {
        throw new Error('path is not a folder that the server can read');
      }
      return {
        path: folderPath,
        parent: folderPath === '/' ? null : parentOf(folderPath),
        folders: [...subfolders],
      };
    },
    setFolderAutoScan: (id, autoScan) => {
      const folder = findFolder(id);
      folder.autoScan = autoScan;
      return summary(folder);
    },
    updateFolder: (id, changes) => {
      const folder = findFolder(id);
      const { dryRun = false, ...options } = changes;
      if (Object.keys(changes).length === 0) {
        throw new Error('Nothing to change.');
      }
      const extensions =
        options.extensions === undefined
          ? folder.extensions
          : normalizeExtensions(options.extensions);
      if (extensions === null) {
        throw new Error('File types are 1 to 16 letters or digits, like .stl.');
      }
      const changed: Folder = {
        ...folder,
        recursive: options.recursive ?? folder.recursive,
        autoScan: options.autoScan ?? folder.autoScan,
        rescanMinutes:
          options.rescanMinutes === undefined ? folder.rescanMinutes : options.rescanMinutes,
        extensions,
      };
      const after = folders.map((candidate) => (candidate.id === id ? changed : candidate));
      // Only the models this folder found can be dropped by changing it.
      const removed = new Set(
        [...orphans(after)].filter((modelId) =>
          findModel(modelId).files.some((file) => folderScans(folder, file.path)),
        ),
      );
      if (dryRun) {
        return { ...summary(folder), removedModels: removed.size };
      }
      folders = after;
      dropModels(removed);
      return { ...summary(changed), removedModels: removed.size };
    },
    listTags: () =>
      [...tags].sort(byName).map((tag) => ({
        ...tag,
        modelCount: models.filter((model) => links.get(model.id)?.has(tag.id) === true).length,
      })),
    createTag: (name) => {
      const cleaned = cleanTagName(name);
      if (cleaned !== null && tags.some((tag) => sameName(tag.name, cleaned))) {
        throw new Error('A tag with this name already exists.');
      }
      return { ...findOrMakeTag(name) };
    },
    renameTag: (id, name) => {
      const tag = tags.find((candidate) => candidate.id === id);
      if (tag === undefined) {
        throw new Error('This tag doesn’t exist.');
      }
      const cleaned = cleanTagName(name);
      if (cleaned === null) {
        throw new Error('Tag names are 1 to 40 characters, without control characters.');
      }
      if (tags.some((other) => other.id !== id && sameName(other.name, cleaned))) {
        throw new Error('A tag with this name already exists.');
      }
      tag.name = cleaned;
      return { ...tag };
    },
    deleteTag: (id) => {
      const index = tags.findIndex((tag) => tag.id === id);
      if (index === -1) {
        throw new Error('This tag doesn’t exist.');
      }
      const modelCount = models.filter((model) => links.get(model.id)?.has(id)).length;
      tags.splice(index, 1);
      for (const ids of links.values()) {
        ids.delete(id);
      }
      return { modelCount };
    },
    addModelTag: (modelId, name) => {
      findModel(modelId);
      const tag = findOrMakeTag(name);
      links.set(modelId, (links.get(modelId) ?? new Set()).add(tag.id));
      return tagsOf(modelId);
    },
    removeModelTag: (modelId, tagId) => {
      findModel(modelId);
      links.get(modelId)?.delete(tagId);
      return tagsOf(modelId);
    },
    listNotes: () =>
      models.flatMap((model): NoteEntry[] => {
        const text = notes.get(model.id);
        return text === undefined ? [] : [{ id: model.id, notes: text }];
      }),
    getNotes: (modelId) => {
      findModel(modelId);
      return notes.get(modelId) ?? '';
    },
    setNotes: (modelId, text) => {
      findModel(modelId);
      const cleaned = cleanNotes(text);
      if (cleaned === null) {
        throw new Error('This note is too long or has characters that aren’t allowed.');
      }
      if (cleaned === '') {
        notes.delete(modelId);
      } else {
        notes.set(modelId, cleaned);
      }
      return cleaned;
    },
    getSettings: () => ({ ...settings }),
    saveSettings: (changed) => {
      const thumbnailMaxMb = validThumbnailMaxMb(changed.thumbnailMaxMb);
      if (thumbnailMaxMb === null) {
        throw new Error('thumbnailMaxMb must be a whole number from 1 to 500');
      }
      const raised = thumbnailMaxMb > settings.thumbnailMaxMb;
      settings = { ...settings, thumbnailMaxMb };
      // Like the server, a higher limit says how many models it draws now. Every
      // model of the demo got its thumbnail when the demo was built, so none
      // waits on a higher limit.
      return raised ? { settings: { ...settings }, drawing: 0 } : { settings: { ...settings } };
    },
  };

  // The starting library: the Models folder, scanned when the demo was built, with the demo tags.
  folders.push({
    id: nextFolderId++,
    path: DEMO_MODELS_FOLDER,
    recursive: true,
    extensions: [...DEFAULT_FOLDER_EXTENSIONS],
    autoScan: true,
    rescanMinutes: null,
    createdAt: samples[0]?.firstSeenAt ?? now().toISOString(),
  });
  for (const sample of samples) {
    const filePath = demoPathOf(sample);
    models.push({
      ...sample,
      id: nextModelId++,
      path: filePath,
      source: 'scan',
      files: sample.files.map((file) => ({ ...file, path: filePath })),
    });
  }
  for (const { name, models: names } of DEMO_TAGS) {
    for (const model of models.filter((candidate) => names.includes(candidate.name))) {
      library.addModelTag(model.id, name);
    }
  }
  return library;
}
