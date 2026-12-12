import {
  LIBRARY_CHANGED_EVENT,
  type AuthStatus,
  SCAN_PROGRESS_EVENT,
  type ScanProgressEvent,
  type BrowseResponse,
  type FileInfoResponse,
  type GcodeInfoResponse,
  type ProjectPicture,
  type Folder,
  type ModelFile,
  type ModelPart,
  type FolderSummary,
  type FoldersResponse,
  type Model,
  type ModelsResponse,
  type ModelTagsResponse,
  type NoteEntry,
  type NotesResponse,
  type AllNotesResponse,
  type RemoveTagResponse,
  type Tag,
  type TagsResponse,
  type TagSummary,
  type RemoveFolderResponse,
  type SamplesResponse,
  type ScanResponse,
  type ScanSummary,
  type ServerSettings,
  type SettingsResponse,
  type UpdateFolderRequest,
  type UpdateFolderResponse,
} from '@layerloft/shared';

/**
 * Everything the UI needs from the library. The UI only talks to this
 * interface, so it can be backed by the real server, by fake data in tests, or
 * (later) by static demo data.
 */
export interface LibraryApi {
  listModels(): Promise<Model[]>;
  /** The sample models that ship with Layerloft. */
  listSamples(): Promise<Model[]>;
  scan(): Promise<ScanSummary>;
  /** The watched folders, with how many models are in each. */
  listFolders(): Promise<FolderSummary[]>;
  /** Starts watching a folder on the server. Rejects if it does not exist. */
  addFolder(path: string, recursive: boolean): Promise<Folder>;
  /** Stops watching a folder and removes its models from the library. No file is touched. */
  removeFolder(id: number): Promise<RemoveFolderResponse>;
  /** The sub-folders of a folder on the server. Starts at the home folder without a path. */
  browse(path?: string): Promise<BrowseResponse>;
  /** Turns automatic scanning of a folder on or off. */
  setFolderAutoScan(id: number, autoScan: boolean): Promise<FolderSummary>;
  /**
   * Changes the options of a folder. Models that no watched folder covers any
   * more are removed from the library (no file is touched). With `dryRun`
   * nothing changes, and `removedModels` says how many would be removed.
   */
  updateFolder(id: number, changes: UpdateFolderRequest): Promise<UpdateFolderResponse>;
  /**
   * Calls `onChange` whenever the library or the watched folders change on the
   * server, for example after an automatic scan. Returns a function that stops
   * listening. `onScanProgress` hears where a running scan is, including a scan
   * that someone else started or that started by itself.
   */
  subscribe(onChange: () => void, onScanProgress?: (event: ScanProgressEvent) => void): () => void;
  /** Who is looking, and whether this browser may change things. */
  getAuth(): Promise<AuthStatus>;
  /** Sets the owner password the first time, and signs in. Only from the server's own computer. */
  setUpPassword(password: string): Promise<AuthStatus>;
  /** Signs in as the owner. Rejects with a message if the password is wrong. */
  signIn(password: string): Promise<AuthStatus>;
  signOut(): Promise<AuthStatus>;
  /** Every tag with how many models have it. */
  listTags(): Promise<TagSummary[]>;
  /** Makes a tag. Rejects if the name is not allowed or is taken. */
  createTag(name: string): Promise<Tag>;
  renameTag(id: number, name: string): Promise<Tag>;
  /** Deletes a tag and takes it off its models. No model file is touched. */
  deleteTag(id: number): Promise<RemoveTagResponse>;
  /** Puts a tag on a model, making the tag if it is new. Gives the model's tags. */
  addModelTag(modelId: number, name: string): Promise<Tag[]>;
  /** Takes a tag off a model. Gives the model's tags. */
  removeModelTag(modelId: number, tagId: number): Promise<Tag[]>;
  /** Every note that is not empty, to search in the browser. */
  listNotes(): Promise<NoteEntry[]>;
  /** The note of a model. An empty string means none. */
  getNotes(modelId: number): Promise<string>;
  /** Saves the note of a model, replacing the old one. Gives the note as stored. */
  setNotes(modelId: number, notes: string): Promise<string>;
  /** Where the bytes of a model file can be loaded from, for the 3D preview. */
  fileUrl(file: ModelFile): string;
  /** Where the bytes of one model file inside a zip can be loaded from. */
  partUrl(file: ModelFile, part: ModelPart): string;
  /** What a 3MF says about itself and which pictures its project holds. Nothing for other files. */
  getFileInfo(file: ModelFile): Promise<FileInfoResponse>;
  /** Where one project picture of a 3MF can be loaded from. */
  pictureUrl(file: ModelFile, picture: ProjectPicture): string;
  /** The same for a 3MF inside a zip. Nothing for other pieces. */
  getPartInfo(part: ModelPart): Promise<FileInfoResponse>;
  /** Where one project picture of a 3MF inside a zip can be loaded from. */
  partPictureUrl(part: ModelPart, picture: ProjectPicture): string;
  /** What the slicer wrote about the print in a G-code file. Nothing for other files. */
  getGcodeInfo(file: ModelFile): Promise<GcodeInfoResponse>;
  /** The settings the server uses, such as the biggest model that gets a thumbnail. */
  getSettings(): Promise<ServerSettings>;
  /**
   * Saves the settings the server uses, and gives them back as saved, with how
   * many models get a thumbnail now if the size limit went up.
   */
  saveSettings(settings: ServerSettings): Promise<SettingsResponse>;
  /** Where the thumbnail of a model is, if it has one. */
  thumbnailUrl(model: Model): string;
  /** Where the thumbnail of a piece of a zip is. */
  partThumbnailUrl(part: ModelPart): string;
}

async function request<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, init);

  if (!response.ok) {
    let detail = `The server answered with status ${response.status}`;
    try {
      const body = (await response.json()) as { error?: string; message?: string };
      detail = body.error ?? body.message ?? detail;
    } catch {
      // The body was not JSON. Keep the generic message.
    }
    throw new Error(detail);
  }

  return (await response.json()) as T;
}

function jsonBody(method: string, body: unknown): RequestInit {
  return { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) };
}

/** The real library, served by the Layerloft server. */
export const httpApi: LibraryApi = {
  getAuth: () => request<AuthStatus>('/api/auth'),
  setUpPassword: (password) =>
    request<AuthStatus>('/api/auth/setup', jsonBody('POST', { password })),
  signIn: (password) => request<AuthStatus>('/api/auth/login', jsonBody('POST', { password })),
  signOut: () => request<AuthStatus>('/api/auth/logout', { method: 'POST' }),
  async listModels() {
    return (await request<ModelsResponse>('/api/models')).models;
  },
  async listSamples() {
    return (await request<SamplesResponse>('/api/samples')).samples;
  },
  async scan() {
    return (await request<ScanResponse>('/api/scan', { method: 'POST' })).summary;
  },
  async listFolders() {
    return (await request<FoldersResponse>('/api/folders')).folders;
  },
  async addFolder(path, recursive) {
    return await request<Folder>('/api/folders', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ path, recursive }),
    });
  },
  async removeFolder(id) {
    return await request<RemoveFolderResponse>(`/api/folders/${id}`, { method: 'DELETE' });
  },
  async setFolderAutoScan(id, autoScan) {
    return await request<FolderSummary>(`/api/folders/${id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ autoScan }),
    });
  },
  async updateFolder(id, changes) {
    return await request<UpdateFolderResponse>(`/api/folders/${id}`, jsonBody('PATCH', changes));
  },
  subscribe(onChange, onScanProgress) {
    // The browser reconnects by itself if the connection drops.
    const source = new EventSource('/api/events');
    source.addEventListener(LIBRARY_CHANGED_EVENT, onChange);
    if (onScanProgress !== undefined) {
      source.addEventListener(SCAN_PROGRESS_EVENT, (event) => {
        try {
          onScanProgress(JSON.parse((event as MessageEvent<string>).data) as ScanProgressEvent);
        } catch {
          // A message that is not understood is skipped.
        }
      });
    }
    return () => source.close();
  },
  async listTags() {
    return (await request<TagsResponse>('/api/tags')).tags;
  },
  async createTag(name) {
    return await request<Tag>('/api/tags', jsonBody('POST', { name }));
  },
  async renameTag(id, name) {
    return await request<Tag>(`/api/tags/${id}`, jsonBody('PATCH', { name }));
  },
  async deleteTag(id) {
    return await request<RemoveTagResponse>(`/api/tags/${id}`, { method: 'DELETE' });
  },
  async addModelTag(modelId, name) {
    const body = await request<ModelTagsResponse>(
      `/api/models/${modelId}/tags`,
      jsonBody('POST', { name }),
    );
    return body.tags;
  },
  async removeModelTag(modelId, tagId) {
    const body = await request<ModelTagsResponse>(`/api/models/${modelId}/tags/${tagId}`, {
      method: 'DELETE',
    });
    return body.tags;
  },
  async listNotes() {
    return (await request<AllNotesResponse>('/api/notes')).notes;
  },
  async getNotes(modelId) {
    return (await request<NotesResponse>(`/api/models/${modelId}/notes`)).notes;
  },
  async setNotes(modelId, notes) {
    const body = await request<NotesResponse>(
      `/api/models/${modelId}/notes`,
      jsonBody('PUT', { notes }),
    );
    return body.notes;
  },
  fileUrl(file) {
    return `/api/files/${file.id}/content`;
  },
  partUrl(_file, part) {
    return `/api/parts/${part.id}/content`;
  },
  async getFileInfo(file) {
    return await request<FileInfoResponse>(`/api/files/${file.id}/info`);
  },
  pictureUrl(file, picture) {
    return `/api/files/${file.id}/pictures/${picture.index}`;
  },
  async getPartInfo(part) {
    return await request<FileInfoResponse>(`/api/parts/${part.id}/info`);
  },
  partPictureUrl(part, picture) {
    return `/api/parts/${part.id}/pictures/${picture.index}`;
  },
  async getGcodeInfo(file) {
    return await request<GcodeInfoResponse>(`/api/files/${file.id}/gcode`);
  },
  async getSettings() {
    return (await request<SettingsResponse>('/api/settings')).settings;
  },
  async saveSettings(settings) {
    return await request<SettingsResponse>('/api/settings', jsonBody('PUT', settings));
  },
  thumbnailUrl(model) {
    return `/api/thumbnails/${model.hash}`;
  },
  partThumbnailUrl(part) {
    return `/api/thumbnails/${part.thumbnail}`;
  },
  async browse(path) {
    const query = path === undefined ? '' : `?path=${encodeURIComponent(path)}`;
    return await request<BrowseResponse>(`/api/browse${query}`);
  },
};
