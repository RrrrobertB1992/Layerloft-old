import type { Folder, Model, ModelsResponse } from '@layerloft/shared';
import { DEFAULT_COLOR } from '@layerloft/shared/threeMf';
import type { FastifyInstance } from 'fastify';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { buildServer } from '../src/app.js';
import { openDatabase } from '../src/db/database.js';
import { objMaterialLibraries, parseMaterials } from '@layerloft/shared/threeMf';
import { parseObj } from '../src/thumbnails/mesh.js';
import { loadMaterials } from '../src/thumbnails/materials.js';
import { makeZip } from './helpers/zip.js';

const colorOf = (mesh: { colors: Uint8Array }, triangle = 0) => [
  ...mesh.colors.subarray(triangle * 3, triangle * 3 + 3),
];

describe('OBJ colors', () => {
  it('uses the colors of the vertices, averaged over a face', () => {
    const mesh = parseObj(Buffer.from('v 0 0 0 1 0 0\nv 1 0 0 1 0 0\nv 0 1 0 0 0 1\nf 1 2 3\n'));
    expect(colorOf(mesh)).toEqual([170, 0, 85]);
  });

  it('keeps the plain color when only some vertices have a color', () => {
    const mesh = parseObj(Buffer.from('v 0 0 0 1 0 0\nv 1 0 0\nv 0 1 0\nf 1 2 3\n'));
    expect(colorOf(mesh)).toEqual([...DEFAULT_COLOR]);
  });

  it('does not take the weight of a vertex for a color', () => {
    const mesh = parseObj(Buffer.from('v 0 0 0 1\nv 1 0 0 1\nv 0 1 0 1\nf 1 2 3\n'));
    expect(colorOf(mesh)).toEqual([...DEFAULT_COLOR]);
  });

  it('clamps colors outside 0 to 1', () => {
    const mesh = parseObj(Buffer.from('v 0 0 0 2 -1 0\nv 1 0 0 2 -1 0\nv 0 1 0 2 -1 0\nf 1 2 3\n'));
    expect(colorOf(mesh)).toEqual([255, 0, 0]);
  });

  const SQUARE = 'v 0 0 0\nv 1 0 0\nv 1 1 0\nv 0 1 0\n';
  const MATERIALS = 'newmtl red\nKd 1 0 0\nnewmtl blue\nKd 0 0 1\nnewmtl broken\nKd x y z\n';

  it('colors the faces by their material', () => {
    const obj = `${SQUARE}usemtl red\nf 1 2 3\nusemtl blue\nf 1 3 4\nusemtl nothing\nf 1 2 4\n`;
    const mesh = parseObj(Buffer.from(obj), MATERIALS);
    expect(colorOf(mesh, 0)).toEqual([255, 0, 0]);
    expect(colorOf(mesh, 1)).toEqual([0, 0, 255]);
    expect(colorOf(mesh, 2)).toEqual([...DEFAULT_COLOR]);
  });

  it('gives every triangle of a split face the color of its material', () => {
    const mesh = parseObj(Buffer.from(`${SQUARE}usemtl red\nf 1 2 3 4\n`), MATERIALS);
    expect(colorOf(mesh, 0)).toEqual([255, 0, 0]);
    expect(colorOf(mesh, 1)).toEqual([255, 0, 0]);
  });

  it('prefers the material over the vertex colors', () => {
    const obj = 'v 0 0 0 0 1 0\nv 1 0 0 0 1 0\nv 0 1 0 0 1 0\nusemtl red\nf 1 2 3\n';
    expect(colorOf(parseObj(Buffer.from(obj), MATERIALS))).toEqual([255, 0, 0]);
  });

  it('ignores a color it can not read', () => {
    const mesh = parseObj(Buffer.from(`${SQUARE}usemtl broken\nf 1 2 3\n`), MATERIALS);
    expect(colorOf(mesh)).toEqual([...DEFAULT_COLOR]);
  });

  it('reads the material libraries an OBJ asks for, and their colors', () => {
    expect(objMaterialLibraries('mtllib a.mtl\nv 0 0 0\nmtllib a.mtl\nmtllib b c.mtl\n')).toEqual([
      'a.mtl',
      'b c.mtl',
    ]);
    expect([...(parseMaterials(MATERIALS).get('blue') ?? [])]).toEqual([0, 0, 255]);
  });

  it('reads an OBJ with no colors as before', () => {
    expect(colorOf(parseObj(Buffer.from(`${SQUARE}f 1 2 3\n`)))).toEqual([...DEFAULT_COLOR]);
  });
});

describe('loadMaterials', () => {
  const read = async (name: string) => `text of ${name}`;

  it('only reads plain .mtl file names', async () => {
    const asked: string[] = [];
    const text = await loadMaterials(
      'mtllib ../secret.mtl\nmtllib sub/a.mtl\nmtllib a\\b.mtl\nmtllib ..\nmtllib notes.txt\nmtllib ok.mtl\n',
      async (name) => {
        asked.push(name);
        return read(name);
      },
    );
    expect(asked).toEqual(['ok.mtl']);
    expect(text).toBe('text of ok.mtl');
  });

  it('skips a library that can not be read', async () => {
    const text = await loadMaterials('mtllib a.mtl\nmtllib b.mtl\n', async (name) => {
      if (name === 'a.mtl') {
        throw new Error('gone');
      }
      return read(name);
    });
    expect(text).toBe('text of b.mtl');
  });
});

let app: FastifyInstance;
let root: string;
let library: string;

beforeEach(() => {
  root = mkdtempSync(path.join(tmpdir(), 'layerloft-mtl-'));
  library = path.join(root, 'library');
  mkdirSync(library);
  app = buildServer({
    openForTests: true,
    db: openDatabase(':memory:'),
    samplesDir: path.join(root, 'samples'),
  });
});

afterEach(async () => {
  await app.close();
  rmSync(root, { recursive: true, force: true });
});

async function scanLibrary(): Promise<Model[]> {
  const added = await app.inject({
    method: 'POST',
    url: '/api/folders',
    payload: { path: library },
  });
  expect(added.json<Folder>().path).toBe(library);
  await app.inject({ method: 'POST', url: '/api/scan' });
  return (await app.inject({ method: 'GET', url: '/api/models' })).json<ModelsResponse>().models;
}

const OBJ = 'mtllib paint.mtl\nv 0 0 0\nv 1 0 0\nv 0 1 0\nusemtl red\nf 1 2 3\n';
const MTL = 'newmtl red\nKd 1 0 0\n';

describe('GET /api/files/:id/materials', () => {
  it('sends the material library next to an OBJ', async () => {
    writeFileSync(path.join(library, 'a.obj'), OBJ);
    writeFileSync(path.join(library, 'paint.mtl'), MTL);
    const [model] = await scanLibrary();
    const response = await app.inject({
      method: 'GET',
      url: `/api/files/${model!.files[0]!.id}/materials`,
    });
    expect(response.statusCode).toBe(200);
    expect(response.body).toBe(MTL);
    expect(response.headers['content-type']).toContain('text/plain');
  });

  it('answers 404 when the library is missing, or the file is not an OBJ', async () => {
    writeFileSync(path.join(library, 'a.obj'), OBJ);
    writeFileSync(path.join(library, 'b.stl'), 'solid b');
    const models = await scanLibrary();
    for (const model of models) {
      const response = await app.inject({
        method: 'GET',
        url: `/api/files/${model.files[0]!.id}/materials`,
      });
      expect(response.statusCode).toBe(404);
    }
  });

  it('does not follow a link to a file somewhere else', async () => {
    writeFileSync(path.join(root, 'outside.mtl'), MTL);
    symlinkSync(path.join(root, 'outside.mtl'), path.join(library, 'paint.mtl'));
    writeFileSync(path.join(library, 'a.obj'), OBJ);
    const [model] = await scanLibrary();
    const response = await app.inject({
      method: 'GET',
      url: `/api/files/${model!.files[0]!.id}/materials`,
    });
    expect(response.statusCode).toBe(404);
  });

  it('leaves a library over 1 MB alone', async () => {
    writeFileSync(path.join(library, 'a.obj'), OBJ);
    writeFileSync(path.join(library, 'paint.mtl'), `${MTL}${'# x\n'.repeat(400_000)}`);
    const [model] = await scanLibrary();
    const response = await app.inject({
      method: 'GET',
      url: `/api/files/${model!.files[0]!.id}/materials`,
    });
    expect(response.statusCode).toBe(404);
  });
});

describe('GET /api/parts/:id/materials', () => {
  it('sends the material library from the same zip, next to the OBJ first', async () => {
    writeFileSync(
      path.join(library, 'set.zip'),
      makeZip({
        'sub/a.obj': OBJ,
        'sub/paint.mtl': MTL,
        'paint.mtl': 'newmtl red\nKd 0 1 0\n',
      }),
    );
    const [model] = await scanLibrary();
    const part = model!.files[0]!.parts.find((candidate) => candidate.name === 'sub/a.obj')!;
    const response = await app.inject({ method: 'GET', url: `/api/parts/${part.id}/materials` });
    expect(response.statusCode).toBe(200);
    expect(response.body).toBe(MTL);
  });

  it('falls back to the top of the zip, and answers 404 when there is none', async () => {
    writeFileSync(
      path.join(library, 'set.zip'),
      makeZip({ 'sub/a.obj': OBJ, 'paint.mtl': MTL, 'sub/b.obj': 'v 0 0 0\n' }),
    );
    const [model] = await scanLibrary();
    const parts = model!.files[0]!.parts;
    const a = parts.find((part) => part.name === 'sub/a.obj')!;
    const b = parts.find((part) => part.name === 'sub/b.obj')!;
    expect((await app.inject({ method: 'GET', url: `/api/parts/${a.id}/materials` })).body).toBe(
      MTL,
    );
    expect(
      (await app.inject({ method: 'GET', url: `/api/parts/${b.id}/materials` })).statusCode,
    ).toBe(404);
  });
});
