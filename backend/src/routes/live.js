// Live alerts (Server-Sent Events) and the notification inbox.
import { Router } from 'express';
import { asUser } from '../db.js';
import { identity, requireAuth } from '../middleware/auth.js';
import { HttpError } from '../middleware/errors.js';
import { subscribe } from '../lib/live.js';
import { schemas } from '../schemas.js';

const router = Router();

// A long-lived response: the server writes an event whenever something happens.
// The browser reads it with fetch() so the login token can travel in the header.
router.get('/live', requireAuth, async (req, res) => {
  res.set({
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-cache, no-transform',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no', // proxies must not hold events back
  });
  res.flushHeaders();
  const send = (event) => res.write(`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`);
  const unsubscribe = await subscribe(req.user, send, () => res.end());
  res.write('event: ready\ndata: {}\n\n');
  // A comment line every 25 s keeps proxies from closing an idle connection
  const heartbeat = setInterval(() => res.write(': ping\n\n'), 25_000);
  req.on('close', () => {
    clearInterval(heartbeat);
    unsubscribe();
  });
});

// My notifications, newest first, and how many are unread
router.get('/notifications', requireAuth, async (req, res) => {
  res.json(await asUser(identity(req), async (tx) => ({
    unread: await tx.value('SELECT count(*) FROM notifications WHERE read_at IS NULL'),
    items: await tx.all(
      `SELECT id, kind, title, body, batch_id, created_at, read_at
       FROM notifications ORDER BY created_at DESC, id DESC LIMIT 50`),
  })));
});

router.post('/notifications/read-all', requireAuth, async (req, res) => {
  await asUser(identity(req), (tx) => tx.query('UPDATE notifications SET read_at = now() WHERE read_at IS NULL'));
  res.status(204).end();
});

router.post('/notifications/:id/read', requireAuth, async (req, res) => {
  const id = schemas.idParam.parse(req.params.id);
  // Row-level security: someone else's notification simply is not found
  const row = await asUser(identity(req), (tx) => tx.one(
    'UPDATE notifications SET read_at = coalesce(read_at, now()) WHERE id = $1 RETURNING id', [id]));
  if (!row) throw new HttpError(404, 'Notification not found');
  res.status(204).end();
});

export default router;
