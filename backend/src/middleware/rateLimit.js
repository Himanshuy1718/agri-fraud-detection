// A small rate limiter: at most `max` requests per `windowMs` for the same key
// (for example the same IP address and email). Stops password guessing and sign-up spam.
//
// The counts live in memory, which is fine for one server. With several servers you
// would keep them in a shared store such as Redis.
import { config } from '../config.js';

export function rateLimit({ windowMs, max, key, message }) {
  const hits = new Map(); // key -> { count, resetAt }

  // Forget finished windows now and then, so the map does not grow forever
  const sweep = setInterval(() => {
    const now = Date.now();
    for (const [k, v] of hits) if (v.resetAt <= now) hits.delete(k);
  }, windowMs);
  sweep.unref(); // do not keep the process alive just for this

  const middleware = (req, res, next) => {
    if (!config.rateLimitEnabled) return next();
    const k = key(req);
    const now = Date.now();
    let entry = hits.get(k);
    if (!entry || entry.resetAt <= now) {
      entry = { count: 0, resetAt: now + windowMs };
      hits.set(k, entry);
    }
    entry.count += 1;
    const left = Math.max(0, max - entry.count);
    res.set('RateLimit-Limit', String(max));
    res.set('RateLimit-Remaining', String(left));
    if (entry.count > max) {
      const wait = Math.ceil((entry.resetAt - now) / 1000);
      res.set('Retry-After', String(wait));
      return res.status(429).json({ detail: `${message} Try again in ${Math.ceil(wait / 60)} minute(s).` });
    }
    next();
  };
  middleware.reset = () => hits.clear(); // for tests
  return middleware;
}

const lower = (v) => String(v ?? '').toLowerCase();
const MIN = 60 * 1000;

// 10 login attempts per 15 minutes for one email from one address
export const loginLimit = rateLimit({
  windowMs: 15 * MIN, max: 10,
  key: (req) => `${req.ip}|${lower(req.body?.email)}`,
  message: 'Too many login attempts.',
});

// 5 sign-up requests per hour from one address
export const signupLimit = rateLimit({
  windowMs: 60 * MIN, max: 5,
  key: (req) => req.ip,
  message: 'Too many sign-up requests from this network.',
});

// 5 password-change attempts per 15 minutes per account (guessing the current password)
export const passwordLimit = rateLimit({
  windowMs: 15 * MIN, max: 5,
  key: (req) => `user:${req.user?.id}`,
  message: 'Too many password change attempts.',
});
