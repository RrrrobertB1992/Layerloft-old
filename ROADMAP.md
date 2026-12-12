# Roadmap

Everything planned for Layerloft, grouped by area. Each feature is broken into pieces small enough to build in one PR.

**How to read it**

- `[x]` done and merged. `[~]` in an open PR. `[ ]` not started.
- **(owner)** asked for by the owner. **(idea)** suggested by Claude, not yet confirmed. Items with no tag are part of the core plan.
- **Needs:** pieces that must exist first. **Decision:** something the owner still has to settle.
- Keep this file up to date. When a PR finishes, adds, or changes an item, update just that item in the same PR. If that would conflict with another open PR, make a small follow-up PR instead.

## Suggested build order

1. Watched-folder settings (area 5), so folders no longer need the API. Done.
2. Multi-part model layout (area 3), before tags and the viewer depend on the old one.
3. 3D viewer and thumbnails (area 8).
4. Tags, notes, and search (area 9).
5. Login and safe network access (area 11), before exposing Layerloft beyond one computer.
6. Docker and the GitHub Pages demo (area 12).

The rest can be done in any order.

## 1. Project foundation

- [x] Public repo, AGPL-3.0 license, AGENTS.md rules for AI agents
- [x] Monorepo with `shared`, `server`, `web`; TypeScript, ESLint, Prettier
- [x] GitHub Actions CI: format, lint, typecheck, test, build
- [x] Unit and API tests (server and web)
- [ ] Branch protection on `main`: require a PR, block force-push and deletion, no bypass. **Owner action in GitHub settings.**
- [ ] Release process: version numbers, changelog, tagged releases
- [ ] Upgrade to TypeScript 7 when typescript-eslint supports it (pinned to 6.0.3 for now)
- [ ] Refresh the stale "tech stack has not been chosen yet" paragraph in AGENTS.md

## 2. Data storage

- [x] SQLite database with versioned migrations
- [x] Refuses to open a database written by a newer version
- [ ] Automatic backup of the database (idea)
  - [x] Always one before a migration runs. Saved in the `backups` folder of the data folder, the newest 5 kept. If it can't be made, the update stops and the database is not changed.
  - [ ] A regular backup on a schedule, and a button to make one
- [ ] Export and import of tags, notes, and other organizing data as a plain file, so nothing is locked in (idea)
- [ ] New tables, added by the features that need them:
  - [x] tags and model-tag links
  - [x] notes
  - [x] 3MF information and the list of project pictures (`file_info`, `file_pictures`, and `part_info`, `part_pictures` for 3MF files inside zips)
  - [ ] collections
  - [ ] model sources (site, creator, link, license)
  - [ ] attached files
  - [ ] print history

## 3. Models and files

- [ ] **Multi-part models (owner).** One model entry can have several files, for example a puzzle that comes as one zip with six pieces.
  - [x] Database layout: a model has one or more files. Do this before tags exist, because tags attach to models. Every model still has exactly one file, and the API now lists them in `files`.
  - [x] Scanner: a zip in a watched folder becomes one model. The zip is read in place, never extracted. It is hashed as a whole, and the model files inside are listed from its index (`parts`). The same file in two zips is two models, on purpose.
  - [x] Detail page lists every piece, with its own size and type. The files of a model are listed, and the model files inside a zip are indented under it.
  - [ ] Viewer shows the pieces, one at a time or together (see area 8).
  - [ ] Decision: should a folder of loose files ever count as one model? Today each file is its own model.
- [ ] **Read project info inside a 3MF (owner).** Read the data inside a 3MF when it has it. Layerloft only reads it and never changes the file.
  - [x] Standard 3MF information: title, designer, description, license, copyright, created and modified dates, the program that saved the file, and units. It is read after each scan, in the background, from the top of the file only, and kept in the database (`file_info`), so a page does not open the file again. A file that changed is read again, and one that could not be read is remembered. A description that was saved as HTML is shown as plain text, and its links and pictures are never loaded.
  - [x] Project pictures: the pictures a person stored inside the project, such as the ones added in OrcaSlicer or Bambu Studio (the `Auxiliaries/Model Pictures` folder). The previews a slicer draws itself, and the designer's profile picture, are left out. Only their names and sizes are kept in the database (`file_pictures`). A picture is unpacked the first time it is shown and kept outside the model folders, in `files/<first two letters of the file's hash>/<hash>/pictures/`, one folder for each file, so no folder holds thousands of entries. Settings has the number of pictures shown (5 by default) and the biggest picture size (4 MB by default). PNG, JPEG, and WebP only.
  - [x] Show it on the detail page, under "3MF information". It is a plain first layout, and it moves into the redesigned page (see area 6).
  - [x] Read the information of a 3MF inside a zip too. The first 50 3MF files of each zip are read after a scan, one at a time, in memory (a 3MF over 100 MB is skipped), and kept by piece in the database (`part_info`, `part_pictures`). Their pictures are kept in the folder of the zip (`files/<first two letters of the zip's hash>/<hash>/parts/<hash of the piece name>/pictures/`). They show under 3MF information with the name of the zip and the piece. The online demo shows them for the sample zips.
- [ ] Model facts: dimensions, volume, estimated filament use (idea)
- [ ] Attached files per model: photos, instructions, sliced G-code (idea)
- [ ] **More file types (owner).** Support for other kinds of files that people keep with their models, one at a time, each with a small sample.
  - [x] G-code (sliced files from a slicer). Listed in the library like other files, with what the slicer wrote in the file shown on the detail page under "G-code information" (print time, filament used, layer height, slicer). Read from the start and the end of the file only, for PrusaSlicer, OrcaSlicer, Bambu Studio, and Cura. If the slicer saved a picture inside the file, the biggest PNG or JPEG one is the thumbnail. A G-code file has no model to draw, so it keeps the cube icon otherwise. Existing folders pick up `.gcode` by themselves.
  - [ ] Binary G-code (`.bgcode`, from PrusaSlicer for newer Prusa printers), and G-code inside a zip.
  - [ ] A preview of the toolpath (later step).
  - [ ] AMF (an older model format that 3MF replaced). Shown in the viewer and the thumbnails like the other model formats. Low priority, because few programs make it today.
  - [ ] STEP (CAD files). Already listed in the library. Drawing it is the separate item in area 8, because it needs a large extra piece of software.
- [x] Duplicate finder (idea). A **Duplicates** tab in the library shows the models that hold an identical file (same hash), and a model's page lists its identical copies. Only shows them: nothing is deleted or moved.
  - [x] Group the twins next to each other, and keep the tab in the page address (`#/?show=duplicates`, also with a search), so a bookmark or a new tab opens it, and the Library link on a model's page returns to it
  - [ ] Compare their folders and dates

## 4. Scanning

- [x] Read-only scanner with SHA-256 hashing; skips files whose size and date did not change
- [x] Moved files are recognized by hash and keep their identity
- [x] Missing files are kept and marked, and restored if they come back
- [x] Identical copies are tracked separately
- [x] A model's number is never given out again, so an old link to a model that was removed never opens a different model
- [~] Automatic rescans
  - [x] Watch a folder for changes, with a per-folder Auto-scan switch on the Settings page. Network drives often send no change notices, so those need a manual scan.
  - [~] Rescan on a schedule, for folders that can't be watched (such as network drives). Each folder's **Options** has a **Rescan on a schedule** choice: off (the default), every 15 minutes, every hour, every 6 hours, or every day. When a folder is due, the whole library is scanned, and any finished scan starts every wait again. Settings shows when the next scan is due.
- [~] Scan progress while a scan runs. The header shows what the scan is doing (looking for files, reading zips, hashing files, saving), how many files are done out of the total, a bar, and the file it is on. It also shows scans that start by themselves (Auto-scan), and the **Scan now** button waits while any scan runs. The server tells the open pages over the same event stream as library changes (`scan-progress`, at most 5 times a second). The demo shows a short pretend scan with the same display.
- [x] Detect ZIP, 3MF and other containers during a scan (shared with area 3). Zips are done, in the same PR as the zip scanner in area 3. A 3MF is read in the background after the scan (area 3). Other containers (7z, rar) are not planned, because they would need a new dependency.

## 5. Watched folders and adding models

- [x] Add a watched folder through the API
- [x] **Settings page with watched folders**
  - [x] Server: remove a watched folder. Its models are removed from the library, nothing is deleted from disk.
  - [x] Server: folder-browser endpoint, so the screen can pick a folder on the server
  - [x] UI: Settings page, opened from the header, with the "Show samples" switch moved onto it
  - [x] UI: list, add (with a check that the folder exists), and remove folders
  - [x] UI: per-folder "include subfolders" choice when adding
  - [x] UI: per-folder Auto-scan switch (see area 4)
- [x] Change a folder's other options after adding it, and choose file types. **Options** on a folder in Settings changes Include subfolders and the file types. Models that no watched folder covers any more are removed from the library after a warning that says how many (decided by the owner), and come back as new models if the option is turned on again.
- [ ] Manual add, by reference: add a single file without watching its folder. Needs the folder-browser endpoint.
- [ ] Manual add, by copying: copy the file into a Layerloft-managed folder
  - [ ] Decision: where the managed folder lives and who may write to it. This is the one place Layerloft writes model files, so AGENTS.md needs a rule for it first.
- [ ] Import a zip as a single multi-part model (shared with area 3)

## 6. Library views

- [x] Card grid and compact list, with a toggle that is remembered
- [x] Present, Missing, and All tabs with counts
- [x] Scan button with a summary of what changed
- [x] Empty and error states
- [x] Light and dark theme that follows the system
- [x] Sample models, shown while the library is empty, with a "Sample" badge and a "Show samples" switch
- [ ] Sort the library (owner)
  - [x] By name, date added, or size, both directions, in the grid and the list. Saved in the browser.
  - [ ] By type and folder (idea)
- [ ] Filter by file type, size, folder, creator, or source (idea)
- [x] Model detail page, a rough first design that is not finished and will be completely reworked later (see the next item). It shows the basics: name, status, folder, dates, and the list of files. It is opened from the name on a card or in the list. Tags, notes, the 3MF information, and the viewer are on it as simple pieces, and each of them moves into the new design. Editing the other fields comes later.
- [ ] Redo the model detail page completely (owner). What is on the page today is only a placeholder. The whole page is planned to be redesigned: how the sections are laid out, where the picture, tags, notes, 3MF information, preview, and files go, and how the project pictures are shown. The new layout will most likely show the picture at the top at one fixed size. If it does, the "Picture on a model's page" choice in Settings is no longer needed and is removed then. The choice for the pictures next to the pieces of a zip stays unless the new design changes the file list too. Pieces added to the current page, such as the 3MF information, are built simply so they are easy to move. Known inconsistency to settle in the redesign: for a zip, the 3MF information above the preview lists every 3MF piece, one block after the other (up to 50 pieces), while the preview shows only one piece, and that piece may have no information at all (for example an OBJ). The page should make clear which piece the information, the pictures, and the preview belong to, for example by showing the information of the piece that is selected, or by grouping it with the piece in the file list.
- [ ] Bulk select and bulk actions
- [ ] Favorites (idea)
- [ ] Print status: to print, printed, failed (idea)

## 7. Model information, sources, and creators

- [ ] **Edit model information (owner), only where allowed.** Editing changes Layerloft's own data, never the file.
  - [ ] Editable fields: name, notes, creator, source link, license
  - [ ] A per-model lock. Locked models cannot be edited.
  - [ ] Needs the login and permissions work in area 11.
- [ ] **Creator and source (owner).** Where a model came from, such as Thingiverse, Printables, MakerWorld, or "made by me".
  - [ ] Store the creator and source per model
  - [ ] Sort and filter by creator or source
  - [ ] Source link and license shown on the detail page (idea)
- [ ] **Download from online model sites (owner).**
  - [ ] Thingiverse
  - [ ] Printables
  - [ ] MakerWorld
  - [ ] Downloaded models use the site's details (name, creator, license, images, link) and are locked from editing.
  - [ ] Decision: which sites allow this under their terms and API rules, and which need an account or key. Check each one before building it.
  - [ ] This is the first feature that needs the internet. It must stay opt-in, and nothing about your library may be sent anywhere.

## 8. 3D viewing

- [ ] In-browser viewer with three.js. On the model detail page, for STL, OBJ, and 3MF, also for the pieces inside a zip. The page shows the model's thumbnail and a **Load 3D preview** button, and nothing is downloaded until the button is pressed, so a phone on mobile data never loads a model it didn't ask for. The button shows how much will be downloaded, and a file over a size limit (25 MB by default) gets a "This one is big" warning on it. Settings has an on/off switch, the limit, and "Load 3D previews automatically" (off by default, for people who use Layerloft on their own network; big files still wait for the button). All are saved in the browser.
  - [x] STL
  - [x] OBJ, with colors: the colors of its vertices, and the colors of its materials from the `.mtl` file that goes with it (next to it, or in the same zip). Pictures (textures) are not shown. Shown in the Colors button's on/off state like slicer 3MF files, and drawn in the thumbnails too. Checked with built test files only, not with a real colored OBJ yet.
  - [x] 3MF, with the colors and materials of the standard format. Not yet checked with slicer project files (Bambu Studio, OrcaSlicer), whose painted colors use their own extras.
  - [x] Show the filament colors of slicer 3MF files (OrcaSlicer, Bambu Studio) in the viewer, painted colors too, like the thumbnails. Modifiers and other shapes that only change how it is printed are left out. A Colors button above the viewer turns the colors off and on, and is remembered in the browser. The 3MF reading code is shared with the thumbnails (in the shared package), so both always agree.
  - [ ] STEP (harder, needs a converter)
  - [x] Orbit, zoom, pan, reset view
- [ ] Thumbnails
  - [x] Use the preview image stored inside a 3MF when there is one (the thumbnail that the 3MF names in its package, as OrcaSlicer, Bambu Studio, and PrusaSlicer save it). The model is not read then, so the size limit does not apply to it.
  - [x] Render the others. The server draws STL, OBJ, and 3MF (with the colors of the file, OBJ colors from the vertices and the `.mtl` file, and the filament colors of OrcaSlicer and Bambu Studio, painted ones too) after each scan, in the background, and a zip as all its pieces on a plate. Models over the size limit keep the cube.
  - [x] A thumbnail for each piece of a zip, shown in front of the piece in the file list of the model page (up to 50 pieces per zip). A 3MF piece uses its own preview picture, and a zip that holds only one 3MF uses that picture too. A piece over the size limit keeps the cube.
  - [x] Setting for the size of the thumbnails (owner). A slider above the library grid, with five steps, sets how many cards fit in a row (10, 7, 5, 3, or 2), so you can fit more models on the screen or see more detail. 5 is the default, and on a narrow page fewer fit in a row. Settings has two more choices, each with the sizes Tiny, Small, Medium, Large, and Huge: the picture at the top of a model's page (88, 128, 192, 256, or 384 px) and the small pictures next to the pieces of a zip (40, 80, 128, 192, or 256 px). Tiny is the default for both and is the size it was before. All choices are remembered in the browser.
  - [ ] Smoother shading for drawn thumbnails (optional). Thumbnails that Layerloft draws itself are shaded flat, one color for each small triangle of the model, so curved surfaces look slightly grainy next to the pictures slicers make. A smooth option would blend the shading between neighboring triangles. It would be a choice, because a model with sharp edges, such as a cube, can look wrong when smoothed.
  - [x] Setting for the biggest model that gets a thumbnail (owner). **Settings → Thumbnails** has a number from 1 to 500 MB, 50 MB by default. The server keeps it (in the database), because the server draws the thumbnails, so it is the same in every browser. Raising it draws the models that were skipped right away. Lowering it keeps the thumbnails that are already there. A model's own picture (a 3MF preview, a zip's picture, or a G-code picture) is used whatever its size.
  - [x] Use a picture inside a zip as the thumbnail (owner). A zip that holds a PNG, JPEG, or WebP (up to 4 MB) uses it as its thumbnail, as it is, instead of the drawn plate and instead of the preview of its only 3MF. A picture with cover, thumb, or preview in its name comes first, otherwise the first by name. Zips that already had a thumbnail get their picture on the next scan. The picture is not made smaller, so a big photo is downloaded whole on the library page.
  - [x] Cache thumbnails outside the model folders (in the `files` folder of the data folder, in a folder for each file, named by file hash)
  - [x] Organize the thumbnail cache in folders (owner). A thumbnail is `files/<first two letters of the file's hash>/<hash>/thumbnail.png`, the same layout as the project pictures, so everything about one file lives in one folder and no folder gets huge. A piece of a zip has its thumbnail in the zip's folder, in `parts/<hash of the piece's name>/`. Thumbnails from the old flat `thumbnails` folder are moved into place for the models the library knows, and that folder is removed once it is empty. The online demo uses the same layout. Thumbnails of files that are no longer in the library stay in the old folder until you delete them.
- [x] Viewer for each piece of a multi-part model, the pieces inside a zip. Select one piece from the file list, or select the zip to see all its pieces together on a plate (up to 50 pieces). The server unpacks only the entry asked for, in memory (`GET /api/parts/:id/content`).
- [ ] Rework the viewer to be more modern (owner). How the viewer works is planned to be redone, with a more modern look and behavior. The details are not decided yet. Decision: what the new viewer should do and look like, before it is built.
- [ ] Measuring tool (idea)
- [ ] Wireframe and overhang views (idea)
- [ ] Check the model against your printer's bed size (idea)

## 9. Organizing and finding

- [x] Tags: create, rename, delete, add to models, remove from models. Add and remove them on a model's page, manage them in Settings, and filter the library by tags above the models (a model must have every selected tag). An **Untagged** choice comes first in the filter and shows the models that have no tag yet. Names are 1 to 40 characters and not case sensitive. Samples can't be tagged. The demo starts with demo tags (Traffic cone, Multicolor, Print-tested) on its models, with two left untagged. Tags are not sortable or colored yet.
- [x] Notes per model: your own reminders about a model, such as print settings or what to change next time. Add or edit them on a model's page and press **Save notes** (up to 1,000 characters, so they stay short). Simple formatting works (bold, italic, bullet and numbered lists, line breaks), but links, pictures, and HTML stay plain text. Cards and the list show a small note icon, never the text. Samples can't have notes. Notes are separate from a description, which may come from a model site later.
- [x] Search by name, tag, and notes: a search box above the models that filters as you type, in the browser. It looks at the model name, the file names (including files inside zips), the tags, and the note. Several words must all match, in any order, and case does not matter. It works together with the tag filter, shows "3 of 120 models", and the search stays in the address so Back returns to it. The notes are fetched only when you first search. A setting in Settings chooses how files inside zips are treated: show which file matched (default), search them without an explanation, or search model names only.
  - [ ] Also search by creator, once models have a creator field
  - [ ] Search the description on the server, once models have a long description (idea)
- [ ] Collections (idea)
- [ ] Smart collections: saved searches such as "untagged" or "added this week" (idea)
- [ ] Tag and collection export and import (shared with area 2)

## 10. Print workflow

- [ ] Open a model in your slicer, or download it from the app (idea)
- [ ] Print history per model: date, filament, settings, notes, photo of the result (idea)

## 11. Access and security

- [x] Server listens on localhost only by default
- [~] Login and sessions (one owner). Anyone can look at the library, and every change needs the owner's login, so it is read-only when not signed in. The owner sets a password on the page, from the computer that runs Layerloft (until then, only that computer can change things). A login lasts 30 days from last use, wrong passwords are slowed down, and `LAYERLOFT_RESET_PASSWORD=1` removes a forgotten password. The folder picker also needs the login. The demo has no login.
- [ ] Permissions, so that "only if allowed" editing has something to check (needs login)
- [ ] Safe access from other computers on your network, with HTTPS
- [ ] Access over the internet through a third-party service
  - [ ] Decision: which service, and what must be protected before anything is exposed

## 12. Running and sharing

- [x] One command to build and start everything: `./start.sh`
- [x] One command to update to the latest main, or to try a pull request: `./update.sh [number]`
- [x] The server serves the built UI
- [ ] Dockerfile, plus a compose example with the library folders mounted read-only
- [x] GitHub Pages demo: with sample models, working like a Layerloft server, with nothing saved (see below).
  - [x] A static data adapter for the web app (the UI already talks to the data through one interface). `npm run build:demo` builds it, with the sample files and a banner.
  - [x] Build and deploy the demo from CI (`.github/workflows/demo.yml`; CI also checks that the demo builds)
  - [x] A preview of each open PR at its own address, with a link posted on the PR. Only for PRs from branches in this repo. Needs GitHub Pages set to deploy from the `gh-pages` branch (see the README), which is done.
  - [x] Editable demo (owner): in the demo, people can try every feature, such as adding and removing tags and editing notes, with the changes kept only in memory and reset when the page is reloaded. Nothing is saved or sent anywhere. Tags (on a model's page and in Settings) and notes work on the samples, and the search, tag filter, and note icon follow the changes. The banner says so.
  - [x] The demo is the same as a normal server (owner): the same pages and Settings, with Scan now, watched folders, folder options, the thumbnail size limit, and every browser setting. The samples stand in for a pretend watched folder (`/home/demo/Models`, zips in `Zips`). Nothing is saved, not even in the browser, so a reload goes back to the defaults.
  - [ ] Temporary but fully working mode (owner, undecided): pick your own files in the browser and use the app with nothing uploaded or saved. Needs browser versions of the scanner, hashing, and zip reading. Decision: whether to build it, once the demo and previews work.
- [ ] Installable phone web app, or PWA (idea)
- [ ] Native Android app. Decision: whether the PWA is enough.

## 13. Testing and sample data

- [x] Sample models: the traffic cone as STL, OBJ, 3MF, a zip of its three parts, and a 3MF saved by OrcaSlicer, colored OBJs (by vertices, and by a `.mtl` file), and one zip with every case together (all formats, colored OBJs, a shared and a missing `.mtl`). The online demo unpacks the `.mtl` files of sample zips too, so colors show there
- [x] Samples hide automatically once your own models appear, with a switch to show them again
- [x] Test fixtures for broken or unusual files: empty files of every type, a truncated STL, 3MF, and zip, zips with no models or pictures only, and a text file called `.zip`. Made from a few bytes inside the tests (no files committed). They check that the scan lists what it can, reports what it can't read, and does not try again on every scan.
- [ ] Browser-level tests for the UI (idea)
