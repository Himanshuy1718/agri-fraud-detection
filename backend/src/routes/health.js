import { Router } from 'express';
import { config } from '../config.js';
import { databaseIsUp } from '../db.js';

const router = Router();

// Liveness check for Render and monitoring: always 200, reports the database state
router.get('/health', async (req, res) => {
  res.json({ status: 'ok', service: config.appName, database: (await databaseIsUp()) ? 'up' : 'down' });
});

export default router;
