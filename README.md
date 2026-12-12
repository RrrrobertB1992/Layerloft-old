# Layerloft

A local-first library for organizing your 3D printer models.

> Early development. The UI can browse your library (cards or list, with Present and Missing tabs), open a model to see its files (and the model files inside a zip), start a scan, and manage your watched folders from the Settings page.

## Run it

Requires Node.js 22.12 or newer. One command builds and starts everything:

```sh
./start.sh        # or: npm ci && npm start
```

Then open http://127.0.0.1:3000. Press Ctrl+C to stop. The first run installs the dependencies, so it takes a little longer.

To update your copy, or to try a pull request before it is merged:

```sh
./update.sh              # the latest main
./update.sh 25           # pull request #25 (back to main with ./update.sh)
./update.sh 25 --start   # update, then start it
```

It needs your copy to be a git clone. Your own commits and your data folder are never touched. Uncommitted changes to tracked files are put aside with `git stash`, and the script tells you how to get them back. It does not install anything: `./start.sh` installs what changed the next time you start it.

Until you add a folder, the library shows a few sample models (see `samples/`) so there is something to look at. Once your own models are scanned, the samples hide. A **Show samples** switch brings them back.

To add a folder of your own models, select **Settings** in the header, then **Add folder**. Browse the server's folders or type a path, choose whether to include subfolders, and add it. Each folder has an **Auto-scan** switch, on by default. While it is on, Layerloft watches the folder and updates the library a couple of seconds after files are added, changed, moved, renamed, or deleted, and the page updates by itself. While it is off, the folder only updates when you press **Scan now**, which always scans every folder. While a scan runs, from the button or by itself, the header shows where it is: what it is doing, how many files are done out of the total, and the file it is on. You can remove a folder from the same page: Layerloft stops watching it and removes its models from the library, and your files are not touched. The **Show samples** switch is on that page too.

## Goals

- Keep all models on your own machine. Nothing is uploaded anywhere.
- Browse, tag, search, and preview your model collection.
- Never modify or delete your original model files.
- Run as a small self-hosted server with a web UI, reachable from other devices on your network.

## Development

For working on the code, run the server and the UI separately so changes show up right away. Requires Node.js 22.12 or newer.

```sh
npm ci
```

Run the server and the web UI in two terminals:

```sh
npm run dev:server   # API on http://127.0.0.1:3000
npm run dev:web      # UI on http://localhost:5173, forwards /api to the server
```

Checks (the same ones CI runs):

```sh
npm run format:check
npm run lint
npm run typecheck
npm test
npm run build
```

The server listens on `127.0.0.1` only by default. These environment variables change that:

| Variable                | Default      | Meaning                                                                                |
| ----------------------- | ------------ | -------------------------------------------------------------------------------------- |
| `LAYERLOFT_HOST`        | `127.0.0.1`  | Address to listen on                                                                   |
| `LAYERLOFT_PORT`        | `3000`       | Port to listen on                                                                      |
| `LAYERLOFT_DATA_DIR`    | `./data`     | Where Layerloft keeps its own data (library database, thumbnails and project pictures) |
| `LAYERLOFT_SAMPLES_DIR` | `./samples`  | Folder with the sample models                                                          |
| `LAYERLOFT_WEB_DIR`     | `./web/dist` | Folder with the built web UI that the server serves                                    |

### Login

Anyone who can reach Layerloft can look at the library. Changing anything needs the owner's login: scanning, folders and their options, tags, notes, and the thumbnail limit. The page shows "Read-only" and a **Sign in** link until you sign in. The folder picker also needs the login, because it lists folders on the server's disk.

- **First time:** select **Set a password** in the header, on the computer that runs Layerloft (8 to 200 characters). Until a password is set, only that computer can make changes, so a server that is open to your network can't be changed by others.
- **Sign in** from any computer with the password. A login lasts 30 days from when you last used it, and **Sign out** ends it. After 5 wrong passwords in a row, that address must wait 5 minutes.
- The password is kept as a salted scrypt hash and a login as a hash of its secret, so a copy of the database can't be used to sign in. The login cookie is not readable by scripts and is not sent from other sites.
- **Forgot the password?** Start Layerloft once with `LAYERLOFT_RESET_PASSWORD=1 ./start.sh`. That removes the password and every login. Start it normally again and set a new one.
- There is no HTTPS yet, so the password is sent as plain text on your network. Use it on a network you trust, and wait for the HTTPS item in the roadmap before opening Layerloft to the internet. The online demo has no login.

## Static demo

`npm run build:demo` builds a demo of the UI into `web/dist-demo`. It has no server behind it and sends nothing anywhere. It works like Layerloft on your own computer, with the same pages and Settings: the sample models stand in for a pretend folder, `/home/demo/Models` (the zips are in its `Zips` subfolder), which is watched and scanned from the start, with a few demo tags on its models. You can scan, browse and add or remove folders, change a folder's options, tag models, write notes, and change every setting. Nothing is saved, not even in your browser: every change and choice lasts until the page is reloaded, which starts over with the defaults. A banner says it is a demo. The thumbnails are drawn when the demo is built, so the size limit for drawing them changes nothing there.

The demo's paths are relative, so it works from any folder of a static web host. The sample list is written at build time by the real sample code, so it shows what Layerloft finds in each sample, for example the model files inside the zip. The sample files are copied into the demo too, and a thumbnail of each is drawn when it is built.

To try it on your computer:

```sh
npm run build:demo
npm run preview -w web -- --outDir dist-demo
```

### Hosted demo and pull request previews

The `Demo` workflow (`.github/workflows/demo.yml`) builds the demo and publishes it to the `gh-pages` branch, which GitHub Pages serves:

- `main` is published at `https://<owner>.github.io/<repo>/`.
- Each pull request from a branch in this repo is published at `https://<owner>.github.io/<repo>/pr/<number>/`, and the workflow posts the link as a comment on the pull request. Pushing to the pull request updates the same preview and the same comment. Closing it removes the preview. Pull requests from forks get no preview.

The build runs the pull request's code with read-only access. A second job with write access never runs that code: it uses the publish scripts from the default branch (`.github/scripts`) and only copies the built files after checking them. Commits on `gh-pages` are normal commits, and the branch is never force-pushed.

One-time setup, by the repository owner:

1. Merge the pull request that adds the workflow. The first run on `main` creates the `gh-pages` branch.
2. In the repository settings, open Pages, set the source to **Deploy from a branch**, and choose `gh-pages` and `/ (root)`.
3. Check that Settings, Actions, General, Workflow permissions does not block the workflow from asking for `contents: write` and `pull-requests: write` (the workflow requests them itself, but an organization or repository policy that is set to read-only for all workflows can override that).

## How the library works

Layerloft keeps an index of your model files in a SQLite database inside its data folder. Your model files are only ever read, never changed, moved, or deleted.

**Backup before an update.** When an update changes how the database is laid out (a migration), Layerloft first saves a complete copy of it in the `backups` folder of the data folder, named like `layerloft-before-migration-2026-12-12T10-20-30-456Z-v12-to-v13.db` (the time, then the old and new schema versions). A new library has nothing to lose, so it gets no copy. The newest 5 copies are kept, and older ones are deleted. Nothing else in that folder is touched. If the copy can't be made (for example the disk is full), Layerloft stops with a message and does not change the database. To go back, stop Layerloft, replace `layerloft.db` in the data folder with a copy (and delete `layerloft.db-wal` and `layerloft.db-shm` if they exist), and start the older version. The copy holds your tags and notes, and, like the database, no model files.

After each scan, Layerloft makes a thumbnail of each STL, OBJ, and 3MF model (all the pieces of a zip together on a plate) that doesn't have one yet, in the background. A 3MF that was saved by a slicer such as OrcaSlicer carries its own preview picture, and that picture is used as it is (also for a zip that holds only one such 3MF). A zip that holds a picture of its own (PNG, JPEG, or WebP, up to 4 MB), such as a photo of the print, uses that picture instead, as it is: one with cover, thumb, or preview in its name comes first, otherwise the first by name. Zips that got a thumbnail before this rule get their picture on the next scan, if they hold one. Every other model is drawn. Each piece inside a zip (the first 50) gets a thumbnail of its own too, shown in front of the piece in the file list of the model page, made the same way. A piece over the size limit keeps the cube. A thumbnail is a file named `thumbnail.png` (a PNG, or the zip's own JPEG or WebP picture), in the folder of its file inside the `files` folder of the data folder, never in your model folders: `files/<first two letters of the file's hash>/<hash>/thumbnail.png`, and for a piece of a zip, in the zip's folder, `parts/<hash of the piece's name>/thumbnail.png`. Each file has a folder of its own, inside a folder for the first two letters, so no folder ever holds thousands of entries, and the project pictures of the same file are in that folder too. The folder is named by the hash, so renaming or moving a model never breaks it. Thumbnails from before this layout (all in one `thumbnails` folder) are moved into place the first time Layerloft starts and has the library, and that folder is removed when nothing is left in it. It is safe to delete the thumbnails: the next scan draws them again. Models over the size limit, and files that can't be read as a model, keep the cube icon. The limit is 50 MB unless you change it in **Settings → Thumbnails** (1 to 500 MB, kept by the server for every browser). A higher limit draws the models that were skipped right away. A lower one keeps the thumbnails that are already there. The drawing is done by Layerloft itself, with no graphics card. A thumbnail is made once per file: to redo them, for example after a change like this one, delete the `thumbnail.png` files (or the whole `files` folder, which also holds the unpacked project pictures).

How big the thumbnails are is your choice, per browser. A slider above the library grid sets how many cards are in a row (10, 7, 5, 3, or 2; 5 is the default, and a narrow page fits fewer). In **Settings**, the **Thumbnails** section has two choices, each with the sizes Tiny, Small, Medium, Large, and Huge (Tiny is the default): the picture at the top of a model's page (88 to 384 px), and the pictures next to the pieces of a zip (40 to 256 px). The thumbnails are drawn at 512 × 512 pixels, so they stay sharp at the bigger sizes.

**Sorting.** The **Sort by** choice above the models sorts the library by name, date added, or size, in the grid and in the list. The button next to it flips the direction. Choosing a key picks its usual direction: A to Z for name, newest first for date added, biggest first for size. Names ignore capital letters and put numbers in number order (`part2` before `part10`). Models that are equal come by name, so the order never jumps. Sorting works together with the tag filter and the search, and the choice is saved in your browser. The date added is when Layerloft first saw the file.

On a model's page, the 3D view does not load by itself. The preview area shows the thumbnail (the cube if there is none yet) and a **Load 3D preview** button, with how much will be downloaded, so a phone on mobile data never loads a model it didn't ask for. A file over the size limit in **Settings → 3D previews** (25 MB by default) gets a "This one is big" warning next to the button. In the same place you can turn the previews off, change the limit, or turn on **Load 3D previews automatically**, which loads every file at or under the limit without a click (off by default; it suits using Layerloft on your own network). These choices are saved in your browser.

The 3D preview on a model's page shows a 3MF that OrcaSlicer or Bambu Studio saved in the colors of its filaments, painted areas included, like its thumbnail. Modifiers, negative parts, and support blockers, which only change how the model is printed, are left out. A **Colors** button above the preview turns the colors off (plain color) and on again, and is remembered in your browser. An OBJ with colors is shown the same way: in the colors of its vertices (`v x y z r g b`), or of the materials in the `.mtl` file it names (`mtllib`, `usemtl`, `Kd`), which Layerloft looks for next to the OBJ, or in the same zip, and only reads. Pictures (textures) are not shown. Any other file looks as before. Thumbnails of OBJ files made before this change stay gray: delete their `thumbnail.png` files to draw them again.

**Tags** are labels you put on models, then use to filter the library. Add or remove them on a model's page, and make, rename, or delete them in **Settings**. In the library, select one or more tags above the models to see only the models that have every selected tag. **Untagged** comes first in that row and shows the models that have no tag yet, which is handy for tagging the rest. It can't be combined with a tag, and the samples are never counted as untagged. A tag name is 1 to 40 characters, and "Cosplay" and "cosplay" are the same tag. Tags are kept in Layerloft's own database, never in your model files, and they stay on a model that goes missing and comes back. Deleting a tag takes it off its models and changes no file. The sample models can't be tagged. The online demo starts with a few demo tags on its models, and works the same way, but nothing is kept after a reload.

**Duplicates.** The **Duplicates** tab above the models shows the models that hold an identical file, found by the hash of the file content that every scan already makes, so names and folders don't matter (for example `cone.stl` and `cone (1).stl` in another folder). The count on the tab is how many models have a twin. A model's page lists its **Identical copies**, with links. Only your present models are compared: a missing file is not a copy, and the samples are left out. Layerloft only shows them. It never deletes or moves a file, so you decide which copy to keep. It works together with the tag filter, the search, and sorting, and the copies of a model are listed next to each other. The tab is part of the page address (`#/?show=duplicates`), so a bookmark or a new tab opens it.

- **Watched folders** are scanned for model files (`.stl`, `.3mf`, `.obj`, `.step`, `.stp`, `.gcode` by default) and for zip files. Symbolic links are skipped.
- **Zip files** that contain model files are one model each. Layerloft reads only the zip's index to list the model files inside (in `parts`), and never extracts or changes the zip. The zip is hashed as a whole, so the same model file in two different zips gives two separate models. Folders, other file types, nested zips, and the extra `__MACOSX` files that macOS adds to zips are ignored. A zip with no model files is not a model, and a zip that cannot be read (for example one that is still downloading) is reported by the scan and tried again next time. Folders that were added before zip support were updated to include `.zip`.
- **G-code files** (`.gcode`, sliced files from a slicer) are listed like other models. A model's page shows what the slicer wrote in the file under "G-code information": the print time, the filament used, the layer height, and the slicer. Layerloft reads only the start and the end of the file for this, and remembers it while the server runs. If the slicer saved a picture in the file (PrusaSlicer, OrcaSlicer, Bambu Studio, and Cura can), the biggest PNG or JPEG one is the thumbnail. Otherwise it keeps the cube, because G-code has no model to draw, and it is not shown in 3D. Binary G-code (`.bgcode`) and G-code inside a zip are not read yet. Folders that were added before G-code support were updated to include `.gcode`.
- **Auto-scan** uses the file system's own change notices. Network drives (SMB, NFS, a NAS share) often send none, so for those turn Auto-scan off and use **Scan now**. If a folder can't be watched, Settings says why. Under a folder's **Options** you can also pick **Rescan on a schedule**: every 15 minutes, hour, 6 hours, or day. Layerloft then scans the library by itself when the time comes, and Settings shows when the next scan is due. A scan always covers every folder, and any finished scan, from the button, from Auto-scan, or from a schedule, starts the wait again. When the server starts, folders with Auto-scan on are scanned once to catch up.
- **Folder options** can be changed after adding a folder: press **Options** on a folder in Settings to turn **Include subfolders** on or off and to choose its file types (STL, 3MF, OBJ, STEP, Zip, G-code, and any other type that was set through the API). If the change means some models no longer fit, for example the models in subfolders, Settings first says how many will be removed and asks you to confirm. Removing a model from the library also removes its tags and notes, like removing a folder does, but never touches a file. Turning the option back on brings the files back as new models after the next scan. A model that another watched folder still covers stays.
- A model has one or more files. For now every scanned file is its own model with one file, and the API lists each model's files in `files`. A model is `missing` if any of its files is missing.
- Each file is identified by a SHA-256 hash of its content. Files whose size and modification time did not change are not read again on later scans.
  **Notes** are your own reminders about a model, such as print settings or what to change next time. Open a model's page, press **Add notes** (or **Edit notes**), and press **Save notes**. A note is up to 1,000 characters, because notes are short reminders. You can use `**bold**`, `*italic*`, lines starting with `- ` for bullets, and `1. ` for numbered lists. Links, pictures, and HTML are shown as plain text, never as links. Unsaved changes are kept if you leave the page and come back, and the browser warns you before closing the tab. In the library, a model with a note shows a small note icon next to its name (cards and list), but never the note itself. Notes are kept in Layerloft's own database, never in your model files, and stay on a model that goes missing and comes back. The sample models can't have notes. In the online demo, notes work the same way, but are gone when you reload.
  **Search** is the box above the models. It filters as you type, in your browser, and sends nothing to the server. A model matches when every word you typed appears somewhere in its name, the names of its files (including files inside zips), its tags, or its note. The words can be in different places and in any order, and capital letters don't matter. Search works together with the tag filter. The search is kept in the address (for example `#/?q=cone`), so Back from a model returns to your results. A model that matched only through a file inside a zip shows "Matches: file.stl" on its card. In **Settings → Search** you can instead search zips without that line, or search model names only (not the files inside zips). The choice is saved in your browser. Layerloft fetches the notes only the first time you search.
- **3MF information** is what a 3MF says about itself: title, designer, description, license, copyright, created and modified dates, the program that saved it, and its units. After each scan, Layerloft reads this from every new or changed 3MF, in the background, and keeps it in its database, so a model's page does not have to open the file again. Only the start of the model file is read, and a file that could not be read is remembered, so it is not tried again until it changes. A description that was saved as HTML (model sites do this) is shown as plain text, and its links and pictures are never loaded. The information is shown under **3MF information** on a model's page, and it is read-only: Layerloft never changes the file. This is a plain first layout, because the model page is planned to be redone. A 3MF inside a zip is read too (see below).
  **Project pictures** are the pictures stored inside a 3MF project, such as the ones added in OrcaSlicer or Bambu Studio (the `Auxiliaries/Model Pictures` folder). The previews that a slicer draws itself, and the designer's profile picture, are not project pictures. They show under **3MF information** and open full size in a new tab. Only the names and sizes are kept in the database. A picture is unpacked from the 3MF the first time it is shown, and kept in the `files` folder of the data folder, never in your model folders, as `files/<first two letters of the file's hash>/<hash>/pictures/<number>.<type>`: one folder for each file, inside a folder for the first two letters, so no folder ever holds thousands of entries. It is named by the hash of the file, so renaming or moving a model never breaks it. It is safe to delete the `files` folder: pictures are unpacked again when needed. PNG, JPEG, and WebP are shown (not SVG, which can carry scripts). In **Settings → Project pictures** you choose how many pictures a page shows (5 by default, up to 20) and how big each may be (4 MB by default, up to 10 MB). Pictures over the limit, or past the count, are skipped, and the page says how many. These two choices are saved in your browser. The online demo shows the information and the project picture of the sample 3MF.
  **3MF files inside zips** are read the same way, for the first 50 3MF files of each zip (in the order of their names). Each one is unpacked in memory, one at a time, and nothing is written to your model folders. A 3MF over 100 MB is not read, and a piece that is not a readable 3MF is remembered as such until its zip changes. What was read is kept in the database by the piece, and shows under **3MF information** with the name of the zip and the piece. A picture from such a 3MF is kept in the folder of its zip, as `files/<first two letters of the zip's hash>/<hash of the zip>/parts/<hash of the piece's name>/pictures/<number>.<type>`. The same cache rules apply: it is safe to delete the `files` folder, and the picture limits in Settings count for each 3MF.
- **Moved files** are recognized by their hash, so a model keeps its identity (and later its tags and notes) when you reorganize your folders.
- **Missing files** are kept and marked `missing`, not deleted. If the same file shows up again, even at another path in a watched folder, the model is restored.

## API (early, will change)

| Endpoint                             | What it does                                                                                                                                       |
| ------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /api/health`                    | Is the server running                                                                                                                              |
| `GET /api/folders`                   | List the watched folders, with model counts                                                                                                        |
| `POST /api/folders`                  | Add a watched folder: `{ "path": "/abs/path", "recursive": true }`                                                                                 |
| `DELETE /api/folders/:id`            | Stop watching a folder and remove its models from the library                                                                                      |
| `PATCH /api/folders/:id`             | Change options: `autoScan`, `recursive`, `extensions`; `dryRun` only counts removals (see Folder options)                                          |
| `GET /api/browse?path=/abs/path`     | List the sub-folders of a folder on the server (home by default)                                                                                   |
| `GET /api/events`                    | Server-sent events: `library-changed` when the library changes                                                                                     |
| `POST /api/scan`                     | Scan the watched folders and return a summary of what changed                                                                                      |
| `GET /api/files/:id/content`         | The bytes of one model file, for the 3D preview. Read-only, and only for files the library knows (sample files have negative ids)                  |
| `GET /api/files/:id/info`            | What a 3MF says about itself and the list of its project pictures (`info` is null for other files, or before the scan has read it)                 |
| `GET /api/files/:id/gcode`           | What the slicer wrote in a G-code file: print seconds, filament grams and mm, layer height, slicer (`info` is null for other files)                |
| `GET /api/parts/:id/info`            | The same for a 3MF inside a zip                                                                                                                    |
| `GET /api/parts/:id/pictures/:index` | One project picture of a 3MF inside a zip, unpacked in memory the first time and kept in the picture cache                                         |
| `GET /api/files/:id/pictures/:index` | One project picture of a 3MF, by its number in that list. Read-only, kept in the data folder's `files` folder, PNG, JPEG, or WebP, 10 MB at most   |
| `GET /api/thumbnails/:hash`          | The thumbnail of a model (PNG, or a zip's own JPEG or WebP), named by the hash of its file. No content (204) if there isn't one                    |
| `GET /api/thumbnails/:hash/:piece`   | The thumbnail (PNG) of a piece of a zip: the hash of the zip, then the hash of the piece's name (the `thumbnail` of the piece is `<hash>/<piece>`) |
| `GET /api/parts/:id/content`         | One model file inside a zip, unpacked, for the 3D preview. Read-only, one entry at a time, never written to disk, 200 MB at most                   |
| `GET /api/files/:id/materials`       | The material library (`.mtl`) of an OBJ, found next to it by the name the OBJ asks for, so the preview can show its colors. 404 if there is none   |
| `GET /api/parts/:id/materials`       | The same for an OBJ inside a zip, found in the same zip                                                                                            |
| `GET /api/settings`                  | The settings the server uses: `thumbnailMaxMb`, the biggest model in MB that gets a drawn thumbnail (50 by default)                                |
| `PUT /api/settings`                  | Save them (`thumbnailMaxMb` is a whole number from 1 to 500). A higher limit draws the skipped models right away, and `drawing` says how many      |
| `GET /api/tags`                      | List the tags, with how many models have each                                                                                                      |
| `POST /api/tags`                     | Make a tag: `{ "name": "Cosplay" }`. 409 if the name is taken                                                                                      |
| `PATCH /api/tags/:id`                | Rename a tag: `{ "name": "Costumes" }`                                                                                                             |
| `DELETE /api/tags/:id`               | Delete a tag and take it off its models                                                                                                            |
| `POST /api/models/:id/tags`          | Put a tag on a model, making it if it is new: `{ "name": "Cosplay" }`. Returns the model's tags                                                    |
| `DELETE /api/models/:id/tags/:tagId` | Take a tag off a model. Returns the model's tags                                                                                                   |
| `GET /api/notes`                     | Every note that is not empty: `{ "notes": [{ "id": 3, "notes": "..." }] }`, so the library can search them in the browser                          |
| `GET /api/models/:id/notes`          | The note of a model: `{ "notes": "..." }`. Empty if none. 404 for samples                                                                          |
| `PUT /api/models/:id/notes`          | Save the note: `{ "notes": "..." }`. Up to 1,000 characters; empty removes it. 400 if too long                                                     |
| `GET /api/models?status=missing`     | List models, their files and zip parts, optionally only `present` or `missing`                                                                     |
| `GET /api/samples`                   | List the sample models that ship with Layerloft                                                                                                    |

Everything above that reads (`GET`) is open. Every request that changes something (`POST`, `PUT`, `PATCH`, `DELETE`), and `GET /api/browse`, needs the owner's login cookie and answers 401 without it (403 before a password is set, unless it comes from the server's own computer). The login itself:

| Endpoint                | What it does                                                                                                    |
| ----------------------- | --------------------------------------------------------------------------------------------------------------- |
| `GET /api/auth`         | `{ configured, signedIn, canChange, canSetUp }` for the caller                                                  |
| `POST /api/auth/setup`  | Set the first password, `{ "password": "..." }`, from the server's own computer only. 409 if one is set already |
| `POST /api/auth/login`  | Sign in with `{ "password": "..." }`. 401 if wrong, 429 after 5 wrong passwords in a row                        |
| `POST /api/auth/logout` | Sign out                                                                                                        |

There is no HTTPS yet, so keep the server on `127.0.0.1` (the default), or on a network you trust.

## Project layout

- `shared/`: types and constants used by both the server and the web UI
- `server/`: the Fastify API server
- `web/`: the React UI, built with Vite. `npm run build:demo` builds the static demo from it

## License

Licensed under the [GNU Affero General Public License v3.0](LICENSE).
