/**
 * Database migrations, applied in order. The number of migrations that have
 * run is stored in SQLite's `user_version`.
 *
 * Never edit or reorder a migration that has been released. Add a new one at
 * the end instead.
 */
export const migrations: readonly string[] = [
  // 1: folders to scan, and the models found in them or added by hand
  `
  CREATE TABLE folders (
    id INTEGER PRIMARY KEY,
    path TEXT NOT NULL UNIQUE,
    recursive INTEGER NOT NULL DEFAULT 1 CHECK (recursive IN (0, 1)),
    extensions TEXT NOT NULL,
    created_at TEXT NOT NULL
  ) STRICT;

  CREATE TABLE models (
    id INTEGER PRIMARY KEY,
    path TEXT NOT NULL UNIQUE,
    name TEXT NOT NULL,
    size INTEGER NOT NULL,
    mtime_ms INTEGER NOT NULL,
    hash TEXT NOT NULL,
    status TEXT NOT NULL CHECK (status IN ('present', 'missing')),
    source TEXT NOT NULL CHECK (source IN ('scan', 'manual')),
    first_seen_at TEXT NOT NULL,
    last_seen_at TEXT NOT NULL,
    missing_since TEXT
  ) STRICT;

  CREATE INDEX models_hash ON models (hash);
  CREATE INDEX models_status ON models (status);
  `,

  // 2: per-folder switch for automatic scanning. Folders that already exist
  // stay off, so an update never starts watching anything on its own.
  `
  ALTER TABLE folders ADD COLUMN auto_scan INTEGER NOT NULL DEFAULT 0 CHECK (auto_scan IN (0, 1));
  `,

  // 3: a model can have several files (for example the pieces of a puzzle).
  // The per-file columns move from `models` to the new `model_files` table.
  // Every existing model becomes one model with one file and keeps its id.
  // `models` is rebuilt because SQLite cannot drop its unique `path` column.
  // Only Layerloft's own index changes. No model file is touched.
  `
  CREATE TABLE models_new (
    id INTEGER PRIMARY KEY,
    name TEXT NOT NULL,
    status TEXT NOT NULL CHECK (status IN ('present', 'missing')),
    source TEXT NOT NULL CHECK (source IN ('scan', 'manual')),
    first_seen_at TEXT NOT NULL,
    last_seen_at TEXT NOT NULL,
    missing_since TEXT
  ) STRICT;

  INSERT INTO models_new (id, name, status, source, first_seen_at, last_seen_at, missing_since)
    SELECT id, name, status, source, first_seen_at, last_seen_at, missing_since FROM models;

  CREATE TABLE model_files (
    id INTEGER PRIMARY KEY,
    model_id INTEGER NOT NULL REFERENCES models_new (id) ON DELETE CASCADE,
    path TEXT NOT NULL UNIQUE,
    name TEXT NOT NULL,
    size INTEGER NOT NULL,
    mtime_ms INTEGER NOT NULL,
    hash TEXT NOT NULL,
    status TEXT NOT NULL CHECK (status IN ('present', 'missing')),
    missing_since TEXT
  ) STRICT;

  INSERT INTO model_files (id, model_id, path, name, size, mtime_ms, hash, status, missing_since)
    SELECT id, id, path, name, size, mtime_ms, hash, status, missing_since FROM models;

  DROP TABLE models;
  ALTER TABLE models_new RENAME TO models;

  CREATE INDEX models_status ON models (status);
  CREATE INDEX model_files_model ON model_files (model_id);
  CREATE INDEX model_files_hash ON model_files (hash);
  `,

  // 4: models can come from zip files. `model_parts` lists the model files
  // inside a zip, read from the zip's index. Folders that already exist start
  // scanning for zips too.
  `
  CREATE TABLE model_parts (
    id INTEGER PRIMARY KEY,
    file_id INTEGER NOT NULL REFERENCES model_files (id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    size INTEGER NOT NULL,
    UNIQUE (file_id, name)
  ) STRICT;

  UPDATE folders
     SET extensions = extensions || ',.zip'
   WHERE ',' || extensions || ',' NOT LIKE '%,.zip,%';
  `,

  // 5: tags that the person makes, and which models have them. Names are
  // unique ignoring upper and lower case. A tag is only a label in Layerloft's
  // own data: nothing about a model file changes. Removing a model or a tag
  // removes its links.
  `
  CREATE TABLE tags (
    id INTEGER PRIMARY KEY,
    name TEXT NOT NULL UNIQUE COLLATE NOCASE,
    created_at TEXT NOT NULL
  ) STRICT;

  CREATE TABLE model_tags (
    model_id INTEGER NOT NULL REFERENCES models (id) ON DELETE CASCADE,
    tag_id INTEGER NOT NULL REFERENCES tags (id) ON DELETE CASCADE,
    PRIMARY KEY (model_id, tag_id)
  ) STRICT;

  CREATE INDEX model_tags_tag ON model_tags (tag_id);
  `,

  // 6: a note on each model, in the person's own words. An empty note means
  // none. Like tags, it is Layerloft's own data and never written to a file.
  `
  ALTER TABLE models ADD COLUMN notes TEXT NOT NULL DEFAULT '';
  `,

  // 7: what a 3MF says about itself, read from the file and kept here so pages
  // do not have to open the file again. `file_hash` is the hash of the file
  // that was read, so a changed file is read again. `ok` is 0 for a file that
  // could not be read, so it is not tried again until the reader improves
  // (`reader_version`). `file_pictures` lists the pictures stored in the
  // project, by their name inside the 3MF. The pictures themselves are not
  // stored here.
  `
  CREATE TABLE file_info (
    file_id INTEGER PRIMARY KEY REFERENCES model_files (id) ON DELETE CASCADE,
    file_hash TEXT NOT NULL,
    reader_version INTEGER NOT NULL,
    read_at TEXT NOT NULL,
    ok INTEGER NOT NULL CHECK (ok IN (0, 1)),
    title TEXT NOT NULL DEFAULT '',
    designer TEXT NOT NULL DEFAULT '',
    description TEXT NOT NULL DEFAULT '',
    license TEXT NOT NULL DEFAULT '',
    copyright TEXT NOT NULL DEFAULT '',
    creation_date TEXT NOT NULL DEFAULT '',
    modification_date TEXT NOT NULL DEFAULT '',
    application TEXT NOT NULL DEFAULT '',
    unit TEXT NOT NULL DEFAULT ''
  ) STRICT;

  CREATE TABLE file_pictures (
    file_id INTEGER NOT NULL REFERENCES model_files (id) ON DELETE CASCADE,
    position INTEGER NOT NULL,
    name TEXT NOT NULL,
    size INTEGER NOT NULL,
    PRIMARY KEY (file_id, position)
  ) STRICT;
  `,

  // 8: the same for a 3MF inside a zip, by the id of its piece in
  // `model_parts`. `file_hash` is the hash of the zip, so a changed zip is read
  // again. Removing a piece removes what was read from it.
  `
  CREATE TABLE part_info (
    part_id INTEGER PRIMARY KEY REFERENCES model_parts (id) ON DELETE CASCADE,
    file_hash TEXT NOT NULL,
    reader_version INTEGER NOT NULL,
    read_at TEXT NOT NULL,
    ok INTEGER NOT NULL CHECK (ok IN (0, 1)),
    title TEXT NOT NULL DEFAULT '',
    designer TEXT NOT NULL DEFAULT '',
    description TEXT NOT NULL DEFAULT '',
    license TEXT NOT NULL DEFAULT '',
    copyright TEXT NOT NULL DEFAULT '',
    creation_date TEXT NOT NULL DEFAULT '',
    modification_date TEXT NOT NULL DEFAULT '',
    application TEXT NOT NULL DEFAULT '',
    unit TEXT NOT NULL DEFAULT ''
  ) STRICT;

  CREATE TABLE part_pictures (
    part_id INTEGER NOT NULL REFERENCES model_parts (id) ON DELETE CASCADE,
    position INTEGER NOT NULL,
    name TEXT NOT NULL,
    size INTEGER NOT NULL,
    PRIMARY KEY (part_id, position)
  ) STRICT;
  `,

  // 9: G-code files (sliced prints) are listed too. Folders added before
  // scan for them from now on, like a new folder does.
  `
  UPDATE folders
     SET extensions = extensions || ',.gcode'
   WHERE ',' || extensions || ',' NOT LIKE '%,.gcode,%';
  `,

  // 10: Settings that the server uses, one row for each setting that was
  // changed. A setting without a row has its default.
  `
  CREATE TABLE settings (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
  ) STRICT;
  `,

  // 11: The highest id ever given to a model and to a model file. SQLite gives
  // a new row the highest id in use plus one, so removing the newest model and
  // adding another gave the new one the old id, and an old link opened the new
  // model. New models and files now take the next id after the highest ever
  // given. The triggers keep the counters up to date for every insert.
  `
  CREATE TABLE id_counters (
    name TEXT PRIMARY KEY,
    last INTEGER NOT NULL
  ) STRICT;

  INSERT INTO id_counters (name, last) VALUES
    ('models', COALESCE((SELECT MAX(id) FROM models), 0)),
    ('model_files', COALESCE((SELECT MAX(id) FROM model_files), 0));

  CREATE TRIGGER models_id_counter AFTER INSERT ON models
  BEGIN
    UPDATE id_counters SET last = MAX(last, NEW.id) WHERE name = 'models';
  END;

  CREATE TRIGGER model_files_id_counter AFTER INSERT ON model_files
  BEGIN
    UPDATE id_counters SET last = MAX(last, NEW.id) WHERE name = 'model_files';
  END;
  `,

  // 12: How often a folder is scanned on a schedule, in minutes. Empty means
  // no schedule, which is what every existing folder gets.
  `
  ALTER TABLE folders ADD COLUMN rescan_minutes INTEGER
    CHECK (rescan_minutes IS NULL OR rescan_minutes > 0);
  `,

  // 13: Logins of the owner. Only a hash of each secret is kept, so a copy of
  // the database can't be used to log in. The password hash is in `settings`.
  `
  CREATE TABLE sessions (
    token_hash TEXT PRIMARY KEY,
    expires_at TEXT NOT NULL
  ) STRICT;
  `,
];
