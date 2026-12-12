import {
  hasThreeMfInfo,
  parseThreeMfMetadata,
  type FileInfoResponse,
  type Folder,
  type Model,
  type ModelsResponse,
} from '@layerloft/shared';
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

const META = (name: string, value: string) => `<metadata name="${name}">${value}</metadata>`;
const model = (metadata: string, unit = 'millimeter') =>
  `<?xml version="1.0"?><model unit="${unit}" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02">${metadata}<resources/><build/></model>`;

describe('parseThreeMfMetadata', () => {
  it('reads the standard information', () => {
    const info = parseThreeMfMetadata(
      model(
        META('Title', 'Cone') +
          META('Designer', 'Rrrrobert') +
          META('Description', 'A cone') +
          META('License', 'CC BY 4.0') +
          META('Copyright', '2026 Rrrrobert') +
          META('CreationDate', '2026-12-08') +
          META('ModificationDate', '2026-12-09') +
          META('Application', 'OpenSCAD'),
      ),
    );
    expect(info).toEqual({
      title: 'Cone',
      designer: 'Rrrrobert',
      description: 'A cone',
      license: 'CC BY 4.0',
      copyright: '2026 Rrrrobert',
      creationDate: '2026-12-08',
      modificationDate: '2026-12-09',
      application: 'OpenSCAD',
      unit: 'millimeter',
    });
    expect(hasThreeMfInfo(info)).toBe(true);
  });

  it('gives empty fields, and no info, for a file that says nothing about itself', () => {
    const info = parseThreeMfMetadata(model('', 'inch'));
    expect(info.title).toBe('');
    expect(info.unit).toBe('inch');
    expect(hasThreeMfInfo(info)).toBe(false);
  });

  it('turns an HTML description, even one escaped twice, into plain text without its pictures or links', () => {
    // As OrcaSlicer and Bambu Studio save a description that came from a model site.
    const escaped =
      '&amp;lt;p&amp;gt;Adorable &amp;amp;amp; round&amp;lt;br&amp;gt;Perfect for:&amp;lt;/p&amp;gt;' +
      '&amp;lt;ul&amp;gt;&amp;lt;li&amp;gt;Cake toppers&amp;lt;/li&amp;gt;&amp;lt;li&amp;gt;Party favors&amp;lt;/li&amp;gt;&amp;lt;/ul&amp;gt;' +
      '&amp;lt;p&amp;gt;&amp;lt;img src=&amp;amp;#34;https://example.com/a.png&amp;amp;#34;&amp;gt; Smooth&amp;lt;/p&amp;gt;' +
      '&amp;lt;p&amp;gt;&amp;amp;amp;nbsp;&amp;lt;/p&amp;gt;';
    const { description } = parseThreeMfMetadata(model(META('Description', escaped)));
    expect(description).toBe(
      ['Adorable & round', 'Perfect for:', '', '• Cake toppers', '• Party favors', 'Smooth'].join(
        '\n',
      ),
    );
    expect(description).not.toContain('example.com');
    expect(description).not.toContain('<');
  });

  it('never keeps scripts, and keeps plain text with an ampersand as it is', () => {
    const { description } = parseThreeMfMetadata(
      model(
        META('Description', 'Tom &amp; Jerry<script>alert(1)</script> &lt;b&gt;bold&lt;/b&gt;'),
      ),
    );
    expect(description).toBe('Tom & Jerry bold');
  });

  it('treats [] as empty, and the first non-empty value of a name wins', () => {
    const info = parseThreeMfMetadata(
      model(
        META('CopyRight', '[]') +
          META('Copyright', '[]') +
          META('Title', '') +
          META('Title', 'Second') +
          META('Title', 'Third'),
      ),
    );
    expect(info.copyright).toBe('');
    expect(info.title).toBe('Second');
  });

  it('reads CDATA, single quotes, extra attributes and entities in names and values', () => {
    const info = parseThreeMfMetadata(
      `<model unit='micron'><metadata preserve="1" name='Title'><![CDATA[Fish & Chips]]></metadata>` +
        `<metadata name="Designer">A&#233; &#x42;</metadata><resources/>`,
    );
    expect(info.title).toBe('Fish & Chips');
    expect(info.designer).toBe('Aé B');
    expect(info.unit).toBe('micron');
  });

  it('only reads what comes before the resources', () => {
    const info = parseThreeMfMetadata(
      `<model>${META('Title', 'Top')}<resources></resources>${META('Designer', 'Late')}</model>`,
    );
    expect(info.title).toBe('Top');
    expect(info.designer).toBe('');
  });

  it('gives what came before the cut when the text is cut off', () => {
    const info = parseThreeMfMetadata(`<model>${META('Title', 'Cut')}<metadata name="Designer">Ab`);
    expect(info.title).toBe('Cut');
    expect(info.designer).toBe('');
  });

  it('cuts very long values, and drops characters that are not allowed', () => {
    const info = parseThreeMfMetadata(
      model(META('Title', 'x'.repeat(5000)) + META('Designer', 'a&#0;b&#55357;c')),
    );
    expect(info.title).toHaveLength(200);
    expect(info.designer).toBe('abc');
  });
});

const png = (side = 20): Buffer => encodePng(side, side, new Uint8Array(side * side * 4).fill(255));
const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4]);
const webp = Buffer.concat([Buffer.from('RIFF'), Buffer.alloc(4), Buffer.from('WEBPVP8 ')]);
const rels = (target: string) =>
  `<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Target="${target}" Id="r1" Type="http://schemas.microsoft.com/3dmanufacturing/2013/01/3dmodel"/></Relationships>`;
const PICTURES = 'Auxiliaries/Model Pictures/';

let root: string;
beforeEach(() => {
  root = mkdtempSync(path.join(tmpdir(), 'layerloft-info-'));
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

function write(name: string, entries: Record<string, string | Buffer>): string {
  const full = path.join(root, name);
  writeFileSync(full, makeZip(entries));
  return full;
}

describe('readThreeMfContents', () => {
  it('reads the information and lists only the pictures of the project, sorted by number', async () => {
    const file = write('duck.3mf', {
      '_rels/.rels': rels('/3D/other.model'),
      '3D/other.model': model(META('Title', 'Duck')),
      '3D/3dmodel.model': model(META('Title', 'Not this one')),
      [`${PICTURES}10.png`]: png(),
      [`${PICTURES}2.png`]: png(),
      [`${PICTURES}front.WEBP`]: webp,
      [`${PICTURES}drawing.svg`]: '<svg onload="alert(1)"/>',
      [`${PICTURES}nested/deep.png`]: png(),
      [`${PICTURES}.hidden.png`]: png(),
      'Auxiliaries/Profile Pictures/me.png': png(),
      'Auxiliaries/.thumbnails/thumbnail_3mf.png': png(),
      'Metadata/plate_1.png': png(),
    });
    const contents = await readThreeMfContents(file);
    expect(contents.info.title).toBe('Duck');
    expect(contents.pictures.map((picture) => picture.name)).toEqual([
      `${PICTURES}2.png`,
      `${PICTURES}10.png`,
      `${PICTURES}front.WEBP`,
    ]);
  });

  it('falls back to the usual model file, and lists no pictures when there are none', async () => {
    const contents = await readThreeMfContents(
      write('a.3mf', { '3D/3dmodel.model': model(META('Designer', 'Me')) }),
    );
    expect(contents.info.designer).toBe('Me');
    expect(contents.pictures).toEqual([]);
  });

  it('reads only the start of a big model file', async () => {
    const big = model(META('Title', 'Big')) + ' '.repeat(2 * 1024 * 1024);
    const contents = await readThreeMfContents(write('big.3mf', { '3D/3dmodel.model': big }));
    expect(contents.info.title).toBe('Big');
  });

  it('lists at most 50 pictures', async () => {
    const entries: Record<string, Buffer> = {};
    for (let i = 0; i < 60; i++) {
      entries[`${PICTURES}${i}.png`] = png(16);
    }
    expect((await readThreeMfContents(write('many.3mf', entries))).pictures).toHaveLength(50);
  });

  it('rejects a file that is not a zip', async () => {
    const file = path.join(root, 'bad.3mf');
    writeFileSync(file, 'not a zip');
    await expect(readThreeMfContents(file)).rejects.toThrow();
  });
});

describe('readThreeMfPicture', () => {
  const file = () =>
    write('p.3mf', {
      [`${PICTURES}a.png`]: png(),
      [`${PICTURES}b.jpg`]: jpeg,
      [`${PICTURES}c.webp`]: webp,
      [`${PICTURES}liar.png`]: '<html>not a png</html>',
      'Metadata/plate_1.png': png(),
    });

  it('unpacks one picture', async () => {
    const original = png();
    const f = write('o.3mf', { [`${PICTURES}a.png`]: original });
    expect((await readThreeMfPicture(f, `${PICTURES}a.png`))?.equals(original)).toBe(true);
    expect(await readThreeMfPicture(file(), `${PICTURES}b.jpg`)).not.toBeNull();
    expect(await readThreeMfPicture(file(), `${PICTURES}c.webp`)).not.toBeNull();
  });

  it('refuses bytes that are not the picture type the name says', async () => {
    expect(await readThreeMfPicture(file(), `${PICTURES}liar.png`)).toBeNull();
  });

  it('only gives pictures of the project, and only ones that exist', async () => {
    expect(await readThreeMfPicture(file(), 'Metadata/plate_1.png')).toBeNull();
    expect(await readThreeMfPicture(file(), `${PICTURES}../Metadata/plate_1.png`)).toBeNull();
    expect(await readThreeMfPicture(file(), `${PICTURES}missing.png`)).toBeNull();
  });
});

describe('the 3MF information in the library', () => {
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
  const info = async (fileId: number) =>
    (
      await app.inject({ method: 'GET', url: `/api/files/${fileId}/info` })
    ).json<FileInfoResponse>();

  /** The information is read in the background after a scan, so wait for it. */
  async function waitForInfo(fileId: number, ready: (r: FileInfoResponse) => boolean) {
    for (let attempt = 0; attempt < 100; attempt++) {
      const response = await info(fileId);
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

  it('reads a 3MF after a scan, keeps it, and serves its pictures from a cache folder per file', async () => {
    const original = png();
    write('library/duck.3mf', {
      '3D/3dmodel.model': model(META('Title', 'Duck') + META('Designer', 'Rrrrobert')),
      [`${PICTURES}front.png`]: original,
      [`${PICTURES}back.png`]: png(24),
    });
    await addLibrary();
    await scan();
    const [duck] = await models();
    const fileId = duck!.files[0]!.id;

    const read = await waitForInfo(fileId, (r) => r.info !== null);
    expect(read.info?.title).toBe('Duck');
    expect(read.info?.designer).toBe('Rrrrobert');
    expect(read.pictures).toEqual([
      { index: 0, name: 'back.png', size: png(24).length },
      { index: 1, name: 'front.png', size: original.length },
    ]);

    const picture = await app.inject({ method: 'GET', url: `/api/files/${fileId}/pictures/1` });
    expect(picture.statusCode).toBe(200);
    expect(picture.headers['content-type']).toBe('image/png');
    expect(picture.headers['x-content-type-options']).toBe('nosniff');
    expect(picture.rawPayload.equals(original)).toBe(true);

    // Kept outside the model folder, as <first two letters>/<hash>/pictures/<number>.<type>.
    const hash = duck!.files[0]!.hash;
    const cached = path.join(files, hash.slice(0, 2), hash, 'pictures', '1.png');
    expect(existsSync(cached)).toBe(true);
    expect(readdirSync(library)).toEqual(['duck.3mf']);
  });

  it('answers from the cache when the 3MF is read again', async () => {
    write('library/duck.3mf', {
      '3D/3dmodel.model': model(META('Title', 'Duck')),
      [`${PICTURES}front.png`]: png(),
    });
    await addLibrary();
    await scan();
    const fileId = (await models())[0]!.files[0]!.id;
    await waitForInfo(fileId, (r) => r.info !== null);
    const first = await app.inject({ method: 'GET', url: `/api/files/${fileId}/pictures/0` });
    const second = await app.inject({ method: 'GET', url: `/api/files/${fileId}/pictures/0` });
    expect(second.statusCode).toBe(200);
    expect(second.rawPayload.equals(first.rawPayload)).toBe(true);
  });

  it('reads a changed file again, and forgets its old pictures', async () => {
    write('library/duck.3mf', {
      '3D/3dmodel.model': model(META('Title', 'Old')),
      [`${PICTURES}one.png`]: png(),
    });
    await addLibrary();
    await scan();
    const fileId = (await models())[0]!.files[0]!.id;
    await waitForInfo(fileId, (r) => r.info?.title === 'Old');

    // A different size, so the scan sees that the file changed.
    writeFileSync(
      path.join(library, 'duck.3mf'),
      makeZip({ '3D/3dmodel.model': model(META('Title', 'New')), 'extra.txt': 'more' }),
    );
    await scan();
    const read = await waitForInfo(fileId, (r) => r.info?.title === 'New');
    expect(read.pictures).toEqual([]);
  });

  it('remembers a 3MF that cannot be read, and has no information for other files', async () => {
    writeFileSync(path.join(library, 'broken.3mf'), 'not a zip');
    writeFileSync(path.join(library, 'cone.stl'), 'solid cone');
    await addLibrary();
    await scan();
    const all = await models();
    const broken = all.find((m) => m.name === 'broken.3mf')!;
    const stl = all.find((m) => m.name === 'cone.stl')!;
    expect(await info(broken.files[0]!.id)).toEqual({ info: null, pictures: [] });
    expect(await info(stl.files[0]!.id)).toEqual({ info: null, pictures: [] });
  });

  it('answers 404 for a file or picture that does not exist', async () => {
    write('library/duck.3mf', {
      '3D/3dmodel.model': model(META('Title', 'Duck')),
      [`${PICTURES}front.png`]: png(),
    });
    await addLibrary();
    await scan();
    const fileId = (await models())[0]!.files[0]!.id;
    await waitForInfo(fileId, (r) => r.info !== null);
    expect((await app.inject({ method: 'GET', url: '/api/files/9999/info' })).statusCode).toBe(404);
    expect(
      (await app.inject({ method: 'GET', url: '/api/files/9999/pictures/0' })).statusCode,
    ).toBe(404);
    expect(
      (await app.inject({ method: 'GET', url: `/api/files/${fileId}/pictures/5` })).statusCode,
    ).toBe(404);
    expect(
      (await app.inject({ method: 'GET', url: `/api/files/${fileId}/pictures/-1` })).statusCode,
    ).toBe(400);
  });

  it('does not serve a picture once the file is gone from the folder', async () => {
    const file = write('library/duck.3mf', {
      '3D/3dmodel.model': model(META('Title', 'Duck')),
      [`${PICTURES}front.png`]: png(),
    });
    await addLibrary();
    await scan();
    const fileId = (await models())[0]!.files[0]!.id;
    await waitForInfo(fileId, (r) => r.info !== null);
    rmSync(file);
    expect(
      (await app.inject({ method: 'GET', url: `/api/files/${fileId}/pictures/0` })).statusCode,
    ).toBe(404);
  });

  it('forgets what it read when the folder is removed from the library', async () => {
    write('library/duck.3mf', {
      '3D/3dmodel.model': model(META('Title', 'Duck')),
      [`${PICTURES}front.png`]: png(),
    });
    await addLibrary();
    await scan();
    const fileId = (await models())[0]!.files[0]!.id;
    await waitForInfo(fileId, (r) => r.info !== null);
    const folders = (await app.inject({ method: 'GET', url: '/api/folders' })).json<{
      folders: { id: number }[];
    }>().folders;
    await app.inject({ method: 'DELETE', url: `/api/folders/${folders[0]!.id}` });
    expect(db.prepare('SELECT COUNT(*) AS n FROM file_info').get()).toEqual({ n: 0 });
    expect(db.prepare('SELECT COUNT(*) AS n FROM file_pictures').get()).toEqual({ n: 0 });
  });

  it('reads the information of a sample 3MF without storing it', async () => {
    writeFileSync(
      path.join(samples, 'cone.3mf'),
      makeZip({
        '3D/3dmodel.model': model(META('Title', 'Sample cone')),
        [`${PICTURES}cone.png`]: png(),
      }),
    );
    const sample = (await app.inject({ method: 'GET', url: '/api/samples' })).json<{
      samples: Model[];
    }>().samples[0]!;
    const fileId = sample.files[0]!.id;
    expect(fileId).toBeLessThan(0);
    const read = await info(fileId);
    expect(read.info?.title).toBe('Sample cone');
    expect(read.pictures).toHaveLength(1);
    const picture = await app.inject({ method: 'GET', url: `/api/files/${fileId}/pictures/0` });
    expect(picture.statusCode).toBe(200);
    expect(picture.headers['content-type']).toBe('image/png');
  });
});
