import { createHash } from 'node:crypto';
import type { FileInfoResponse, Folder, Model, ModelsResponse } from '@layerloft/shared';
import type { FastifyInstance } from 'fastify';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { buildServer } from '../src/app.js';
import { openDatabase, type Db } from '../src/db/database.js';
import { readThreeMfContents, readThreeMfPicture } from '../src/library/threeMfInfo.js';
import { encodePng } from '../src/thumbnails/png.js';
import { makeZip } from './helpers/zip.js';

const PICTURES = 'Auxiliaries/Model Pictures/';
const META = (name: string, value: string) => `<metadata name="${name}">${value}</metadata>`;
const model = (metadata: string) =>
  `<?xml version="1.0"?><model unit="millimeter" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02">${metadata}<resources/><build/></model>`;
const png = (side = 20): Buffer => encodePng(side, side, new Uint8Array(side * side * 4).fill(255));

/** A 3MF, as the bytes that go inside a zip. */
const threeMf = (title: string, pictures: Record<string, Buffer> = {}): Buffer =>
  makeZip({
    '3D/3dmodel.model': model(META('Title', title)),
    ...Object.fromEntries(Object.entries(pictures).map(([name, data]) => [PICTURES + name, data])),
  });

let root: string;
beforeEach(() => {
  root = mkdtempSync(path.join(tmpdir(), 'layerloft-zip3mf-'));
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

describe('readThreeMfContents from memory', () => {
  it('reads the same as from a file', async () => {
    const bytes = threeMf('Duck', { 'front.png': png() });
    const file = path.join(root, 'duck.3mf');
    writeFileSync(file, bytes);
    expect(await readThreeMfContents(bytes)).toEqual(await readThreeMfContents(file));
    const picture = await readThreeMfPicture(bytes, `${PICTURES}front.png`);
    expect(picture?.equals(png())).toBe(true);
  });

  it('rejects bytes that are not a zip', async () => {
    await expect(readThreeMfContents(Buffer.from('not a zip at all'))).rejects.toThrow();
  });
});

describe('3MF files inside zips in the library', () => {
  let app: FastifyInstance;
  let db: Db;
  let library: string;
  let samples: string;
  let files: string;

  beforeEach(() => {
    library = path.join(root, 'library');
    samples = path.join(root, 'samples');
    files = path.join(root, 'data', 'files');
    mkdirSync(library);
    mkdirSync(samples);
    db = openDatabase(':memory:');
    app = buildServer({ openForTests: true, db, samplesDir: samples, filesDir: files });
  });
  afterEach(async () => {
    await app.close();
  });

  const scan = async () => {
    await app.inject({ method: 'POST', url: '/api/scan' });
  };
  const models = async (): Promise<Model[]> =>
    (await app.inject({ method: 'GET', url: '/api/models' })).json<ModelsResponse>().models;
  const info = async (partId: number) =>
    (
      await app.inject({ method: 'GET', url: `/api/parts/${partId}/info` })
    ).json<FileInfoResponse>();

  /** The information is read in the background after a scan, so wait for it. */
  async function waitForInfo(partId: number, ready: (r: FileInfoResponse) => boolean) {
    for (let attempt = 0; attempt < 150; attempt++) {
      const response = await info(partId);
      if (ready(response)) {
        return response;
      }
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    throw new Error('The information was not read in time.');
  }

  async function addLibrary() {
    const added = await app.inject({
      method: 'POST',
      url: '/api/folders',
      payload: { path: library },
    });
    expect(added.json<Folder>().path).toBe(library);
  }

  const writeZip = (name: string, entries: Record<string, string | Buffer>, folder = library) =>
    writeFileSync(path.join(folder, name), makeZip(entries));

  const partIdOf = (model: Model, name: string): number =>
    model.files[0]!.parts.find((part) => part.name === name)!.id;

  it('reads the 3MF files in a zip, keeps what they say, and serves their pictures from the folder of the zip', async () => {
    const front = png();
    writeZip('set.zip', {
      'duck.3mf': threeMf('Duck', { 'front.png': front, 'back.png': png(24) }),
      'cone.3mf': threeMf('Cone'),
      'notes.stl': 'solid x\nendsolid x\n',
    });
    await addLibrary();
    await scan();
    const [set] = await models();
    const duck = partIdOf(set!, 'duck.3mf');
    const cone = partIdOf(set!, 'cone.3mf');
    const stl = partIdOf(set!, 'notes.stl');

    const read = await waitForInfo(duck, (r) => r.info !== null);
    expect(read.info?.title).toBe('Duck');
    expect(read.pictures).toEqual([
      { index: 0, name: 'back.png', size: png(24).length },
      { index: 1, name: 'front.png', size: front.length },
    ]);
    expect((await waitForInfo(cone, (r) => r.info !== null)).info?.title).toBe('Cone');
    // A piece that is not a 3MF has nothing, and is not an error.
    expect(await info(stl)).toEqual({ info: null, pictures: [] });

    const picture = await app.inject({ method: 'GET', url: `/api/parts/${duck}/pictures/1` });
    expect(picture.statusCode).toBe(200);
    expect(picture.headers['content-type']).toBe('image/png');
    expect(picture.headers['x-content-type-options']).toBe('nosniff');
    expect(picture.rawPayload.equals(front)).toBe(true);

    // Kept in the folder of the zip: <aa>/<hash>/parts/<hash of the piece name>/pictures/<number>.<type>.
    const hash = set!.files[0]!.hash;
    const piece = createHash('sha256').update('duck.3mf').digest('hex');
    expect(
      existsSync(path.join(files, hash.slice(0, 2), hash, 'parts', piece, 'pictures', '1.png')),
    ).toBe(true);
    expect(readdirSync(library)).toEqual(['set.zip']);
  });

  it('answers from the cache the second time', async () => {
    writeZip('set.zip', { 'duck.3mf': threeMf('Duck', { 'front.png': png() }) });
    await addLibrary();
    await scan();
    const duck = partIdOf((await models())[0]!, 'duck.3mf');
    await waitForInfo(duck, (r) => r.info !== null);
    const first = await app.inject({ method: 'GET', url: `/api/parts/${duck}/pictures/0` });
    const second = await app.inject({ method: 'GET', url: `/api/parts/${duck}/pictures/0` });
    expect(second.statusCode).toBe(200);
    expect(second.rawPayload.equals(first.rawPayload)).toBe(true);
  });

  it('reads a 3MF that is not readable once, and has nothing for it', async () => {
    writeZip('set.zip', {
      'broken.3mf': 'this is not a zip',
      'duck.3mf': threeMf('Duck'),
    });
    await addLibrary();
    await scan();
    const [set] = await models();
    const broken = partIdOf(set!, 'broken.3mf');
    await waitForInfo(partIdOf(set!, 'duck.3mf'), (r) => r.info !== null);
    expect(await info(broken)).toEqual({ info: null, pictures: [] });
    expect(db.prepare('SELECT ok FROM part_info WHERE part_id = ?').get(broken)).toEqual({ ok: 0 });
  });

  it('reads only the first 50 3MF files of a zip, in the order of their names', async () => {
    const entries: Record<string, Buffer> = {};
    for (let i = 0; i < 52; i++) {
      entries[`piece${String(i).padStart(2, '0')}.3mf`] = threeMf(`Piece ${i}`);
    }
    writeZip('many.zip', entries);
    await addLibrary();
    await scan();
    const [many] = await models();
    await waitForInfo(partIdOf(many!, 'piece49.3mf'), (r) => r.info !== null);
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(db.prepare('SELECT COUNT(*) AS n FROM part_info').get()).toEqual({ n: 50 });
    expect(await info(partIdOf(many!, 'piece50.3mf'))).toEqual({ info: null, pictures: [] });
    expect(await info(partIdOf(many!, 'piece51.3mf'))).toEqual({ info: null, pictures: [] });
  });

  it('reads a changed zip again, and forgets the old pictures', async () => {
    writeZip('set.zip', { 'duck.3mf': threeMf('Old', { 'a.png': png() }) });
    await addLibrary();
    await scan();
    let duck = partIdOf((await models())[0]!, 'duck.3mf');
    expect((await waitForInfo(duck, (r) => r.info !== null)).pictures).toHaveLength(1);

    writeZip('set.zip', {
      'duck.3mf': threeMf('New'),
      'extra.txt': 'a longer zip, so it is a new file',
    });
    await scan();
    duck = partIdOf((await models())[0]!, 'duck.3mf');
    const read = await waitForInfo(duck, (r) => r.info?.title === 'New');
    expect(read.pictures).toEqual([]);
  });

  it('answers 404 for a piece or picture that does not exist, and 400 for a bad number', async () => {
    writeZip('set.zip', { 'duck.3mf': threeMf('Duck', { 'a.png': png() }) });
    await addLibrary();
    await scan();
    const duck = partIdOf((await models())[0]!, 'duck.3mf');
    await waitForInfo(duck, (r) => r.info !== null);
    expect((await app.inject({ method: 'GET', url: '/api/parts/99999/info' })).statusCode).toBe(
      404,
    );
    expect(
      (await app.inject({ method: 'GET', url: '/api/parts/99999/pictures/0' })).statusCode,
    ).toBe(404);
    expect(
      (await app.inject({ method: 'GET', url: `/api/parts/${duck}/pictures/5` })).statusCode,
    ).toBe(404);
    expect(
      (await app.inject({ method: 'GET', url: `/api/parts/${duck}/pictures/-1` })).statusCode,
    ).toBe(400);
    expect(
      (await app.inject({ method: 'GET', url: `/api/parts/${duck}/pictures/abc` })).statusCode,
    ).toBe(400);
  });

  it('does not serve a picture once the zip is gone from the folder', async () => {
    writeZip('set.zip', { 'duck.3mf': threeMf('Duck', { 'a.png': png() }) });
    await addLibrary();
    await scan();
    const duck = partIdOf((await models())[0]!, 'duck.3mf');
    await waitForInfo(duck, (r) => r.info !== null);
    rmSync(path.join(library, 'set.zip'));
    expect(
      (await app.inject({ method: 'GET', url: `/api/parts/${duck}/pictures/0` })).statusCode,
    ).toBe(404);
  });

  it('forgets what it read when the folder is removed from the library', async () => {
    writeZip('set.zip', { 'duck.3mf': threeMf('Duck', { 'a.png': png() }) });
    await addLibrary();
    await scan();
    const duck = partIdOf((await models())[0]!, 'duck.3mf');
    await waitForInfo(duck, (r) => r.info !== null);
    const folders = (await app.inject({ method: 'GET', url: '/api/folders' })).json<{
      folders: { id: number }[];
    }>().folders;
    await app.inject({ method: 'DELETE', url: `/api/folders/${folders[0]!.id}` });
    expect(db.prepare('SELECT COUNT(*) AS n FROM part_info').get()).toEqual({ n: 0 });
    expect(db.prepare('SELECT COUNT(*) AS n FROM part_pictures').get()).toEqual({ n: 0 });
  });

  it('reads a 3MF inside a sample zip, without storing it', async () => {
    writeZip('set.zip', { 'cone.3mf': threeMf('Sample cone', { 'cone.png': png() }) }, samples);
    const sample = (await app.inject({ method: 'GET', url: '/api/samples' })).json<{
      samples: Model[];
    }>().samples[0]!;
    const part = sample.files[0]!.parts[0]!;
    expect(part.id).toBeLessThan(0);
    const read = await info(part.id);
    expect(read.info?.title).toBe('Sample cone');
    expect(read.pictures).toHaveLength(1);
    const picture = await app.inject({ method: 'GET', url: `/api/parts/${part.id}/pictures/0` });
    expect(picture.statusCode).toBe(200);
    expect(picture.headers['content-type']).toBe('image/png');
    expect(db.prepare('SELECT COUNT(*) AS n FROM part_info').get()).toEqual({ n: 0 });
  });
});
