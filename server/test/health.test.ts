import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { buildServer } from '../src/app.js';
import { loadConfig } from '../src/config.js';
import { openDatabase } from '../src/db/database.js';

describe('GET /api/health', () => {
  it('reports that the server is running', async () => {
    const app = buildServer({ openForTests: true, db: openDatabase(':memory:') });
    const response = await app.inject({ method: 'GET', url: '/api/health' });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ status: 'ok', name: 'Layerloft' });

    await app.close();
  });
});

describe('loadConfig', () => {
  it('listens on localhost only by default and keeps data in ./data', () => {
    expect(loadConfig({})).toEqual({
      host: '127.0.0.1',
      port: 3000,
      dataDir: path.resolve('data'),
      samplesDir: path.resolve(import.meta.dirname, '..', '..', 'samples'),
      webDir: path.resolve(import.meta.dirname, '..', '..', 'web', 'dist'),
    });
  });

  it('reads the host, port, and data folder from the environment', () => {
    expect(
      loadConfig({
        LAYERLOFT_HOST: '0.0.0.0',
        LAYERLOFT_PORT: '8080',
        LAYERLOFT_DATA_DIR: '/var/lib/layerloft',
        LAYERLOFT_SAMPLES_DIR: '/opt/layerloft/samples',
        LAYERLOFT_WEB_DIR: '/opt/layerloft/web',
      }),
    ).toEqual({
      host: '0.0.0.0',
      port: 8080,
      dataDir: '/var/lib/layerloft',
      samplesDir: '/opt/layerloft/samples',
      webDir: '/opt/layerloft/web',
    });
  });

  it('rejects an invalid port', () => {
    expect(() => loadConfig({ LAYERLOFT_PORT: 'abc' })).toThrow('Invalid LAYERLOFT_PORT');
    expect(() => loadConfig({ LAYERLOFT_PORT: '70000' })).toThrow('Invalid LAYERLOFT_PORT');
  });
});
