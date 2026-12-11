// Entry point: start the HTTP server.
import { createApp } from './app.js';
import { config } from './config.js';
import { pool } from './db.js';
import { closeLive } from './lib/live.js';

const server = createApp().listen(config.port, () => {
  console.log(`${config.appName} listening on http://127.0.0.1:${config.port}  (docs: /docs)`);
});

// On Ctrl+C or when Render stops the app: end live streams (they never finish on their
// own), finish open requests, then close DB connections
for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => {
    closeLive().finally(() => server.close(() => pool.end().then(() => process.exit(0))));
  });
}
