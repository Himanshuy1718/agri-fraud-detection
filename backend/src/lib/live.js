// Live alerts: one database connection LISTENs on the channel the triggers in
// migrations/sql/011_notifications.sql notify, and forwards each message to the open
// browser tabs that should see it (Server-Sent Events, routes/live.js).
//   notification -> only the user it is for
//   flag         -> analysts and admins (their dashboards refresh)
import pg from 'pg';
import { config } from '../config.js';

const CHANNEL = 'agritrust_live';
const subscribers = new Set(); // { userId, role, send, end }
let listener = null;
let connecting = null;

function dispatch(event) {
  for (const sub of subscribers) {
    if (event.type === 'notification' && Number(event.user_id) !== sub.userId) continue;
    if (event.type === 'flag' && !['ANALYST', 'ADMIN'].includes(sub.role)) continue;
    sub.send(event);
  }
}

/** Connect and LISTEN once, the first time somebody subscribes. */
function ensureListener() {
  if (listener) return Promise.resolve();
  connecting ??= (async () => {
    const client = new pg.Client({ connectionString: config.databaseUrl });
    await client.connect();
    await client.query(`LISTEN ${CHANNEL}`);
    client.on('notification', (msg) => {
      try {
        dispatch(JSON.parse(msg.payload));
      } catch (err) {
        console.error('live: bad message', err.message);
      }
    });
    client.on('error', (err) => {
      // Connection lost (database restart...): reconnect while anybody is listening
      console.error('live: listener lost', err.message);
      listener = null;
      client.end().catch(() => {});
      if (subscribers.size) setTimeout(() => ensureListener().catch(() => {}), 2000);
    });
    listener = client;
  })().finally(() => { connecting = null; });
  return connecting;
}

/** Start receiving events for this user. Returns a function that stops it. */
export async function subscribe(user, send, end) {
  await ensureListener();
  const sub = { userId: Number(user.id), role: user.role, send, end };
  subscribers.add(sub);
  return () => subscribers.delete(sub);
}

/** Close every stream and the listener (server shutdown, tests). */
export async function closeLive() {
  for (const sub of subscribers) sub.end?.();
  subscribers.clear();
  if (listener) {
    const client = listener;
    listener = null;
    await client.end().catch(() => {});
  }
}
