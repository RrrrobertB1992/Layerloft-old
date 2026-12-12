import type { SamplesResponse } from '@layerloft/shared';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { buildServer } from '../src/app.js';
import { openDatabase } from '../src/db/database.js';
import { generateThumbnails } from '../src/thumbnails/generate.js';
import { pngPath } from './helpers/thumbs.js';
import { pieceThumbnailKey } from '../src/thumbnails/pieceHash.js';

// The real sample zip with one of every case, in the repo's own samples folder.
const samples = path.resolve(import.meta.dirname, '../../samples');
const app = buildServer({ openForTests: true, db: openDatabase(':memory:'), samplesDir: samples });
const out = mkdtempSync(path.join(tmpdir(), 'layerloft-aio-'));

afterAll(async () => {
  await app.close();
  rmSync(out, { recursive: true, force: true });
});

async function sample() {
  const list = (await app.inject({ method: 'GET', url: '/api/samples' })).json<SamplesResponse>();
  const found = list.samples.find((model) => model.name === 'traffic-cone-all-in-one.zip');
  if (found === undefined) {
    throw new Error('the all-in-one sample is missing');
  }
  return found;
}

describe('traffic-cone-all-in-one.zip', () => {
  it('has one piece of every kind', async () => {
    const names = (await sample()).files[0]!.parts.map((part) => part.name);
    expect(names).toEqual([
      'colors/materials/cone-stripes.obj',
      'colors/missing/cone.obj',
      'colors/shared/blue-cone.obj',
      'colors/shared/red-cone.obj',
      'colors/vertex-colors/cone-height.obj',
      'plain/traffic-cone.3mf',
      'plain/traffic-cone.obj',
      'plain/traffic-cone.stl',
      'slicer/traffic-cone-orca.3mf',
    ]);
  });

  it('finds the right materials for each OBJ', async () => {
    const parts = (await sample()).files[0]!.parts;
    const materials = async (name: string) => {
      const part = parts.find((candidate) => candidate.name === name)!;
      const response = await app.inject({ method: 'GET', url: `/api/parts/${part.id}/materials` });
      return response.statusCode === 200 ? response.body : null;
    };
    // Next to the OBJ.
    expect(await materials('colors/materials/cone-stripes.obj')).toContain('newmtl orange');
    // At the top of the zip, shared by two OBJs.
    expect(await materials('colors/shared/red-cone.obj')).toContain('newmtl red');
    expect(await materials('colors/shared/blue-cone.obj')).toContain('newmtl blue');
    // Colors in the vertices, no .mtl asked for, an .mtl that is not there, and non-OBJ pieces.
    expect(await materials('colors/vertex-colors/cone-height.obj')).toBeNull();
    expect(await materials('colors/missing/cone.obj')).toBeNull();
    expect(await materials('plain/traffic-cone.obj')).toBeNull();
    expect(await materials('plain/traffic-cone.stl')).toBeNull();
  });

  it('draws the zip and every piece, in different colors where there are colors', async () => {
    const model = await sample();
    const file = model.files[0]!;
    const hash = 'a'.repeat(64);
    const summary = await generateThumbnails(out, [
      { hash, path: file.path, name: file.name, parts: file.parts },
    ]);
    expect(summary.failed).toBe(0);
    expect(summary.created).toBe(1 + file.parts.length);

    const picture = (name: string) => readFileSync(pngPath(out, pieceThumbnailKey(hash, name)));
    const plain = picture('plain/traffic-cone.obj');
    expect(picture('colors/materials/cone-stripes.obj').equals(plain)).toBe(false);
    expect(picture('colors/vertex-colors/cone-height.obj').equals(plain)).toBe(false);
    expect(
      picture('colors/shared/red-cone.obj').equals(picture('colors/shared/blue-cone.obj')),
    ).toBe(false);
    // An .mtl that is not there means the plain color.
    expect(picture('colors/missing/cone.obj').equals(plain)).toBe(true);
  });
});
