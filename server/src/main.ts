import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { buildServer } from './app.js';
import { loadConfig } from './config.js';
import { resetOwnerPassword } from './auth/owner.js';
import { openDatabase } from './db/database.js';

const config = loadConfig();

mkdirSync(config.dataDir, { recursive: true });
// Before an update changes the library's database, a copy is kept in the `backups` folder.
const db = openDatabase(path.join(config.dataDir, 'layerloft.db'), {
  backupDir: path.join(config.dataDir, 'backups'),
});
if (process.env.LAYERLOFT_RESET_PASSWORD === '1') {
  resetOwnerPassword(db);
  console.log(
    'The owner password was removed. Start Layerloft without LAYERLOFT_RESET_PASSWORD, then set a new password from this computer.',
  );
}
const app = buildServer({
  db,
  logger: true,
  samplesDir: config.samplesDir,
  oldThumbnailsDir: path.join(config.dataDir, 'thumbnails'),
  filesDir: path.join(config.dataDir, 'files'),
  webDir: config.webDir,
  watch: true,
  ignoreChangesIn: config.dataDir,
});

// Close the server (and with it the database) cleanly when asked to stop.
for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, () => {
    app.log.info(`Received ${signal}, shutting down`);
    app.close().then(
      () => process.exit(0),
      () => process.exit(1),
    );
  });
}

try {
  await app.listen({ host: config.host, port: config.port });
} catch (error) {
  app.log.error(error);
  process.exit(1);
}
