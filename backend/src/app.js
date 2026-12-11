// Builds the Express app: middleware, routes, docs, error handling.
// Kept separate from server.js so tests can use the app without opening a port.
import cors from 'cors';
import express from 'express';
import swaggerUi from 'swagger-ui-express';
import { config } from './config.js';
import { errorHandler, notFound } from './middleware/errors.js';
import { buildOpenApi } from './openapi.js';
import adminRoutes from './routes/admin.js';
import auditRoutes from './routes/audit.js';
import authRoutes from './routes/auth.js';
import batchRoutes from './routes/batches.js';
import caseRoutes from './routes/cases.js';
import certificateRoutes from './routes/certificates.js';
import farmRoutes from './routes/farms.js';
import fraudRoutes from './routes/fraud.js';
import healthRoutes from './routes/health.js';
import liveRoutes from './routes/live.js';
import referenceRoutes from './routes/reference.js';
import shipmentRoutes from './routes/shipments.js';
import traceRoutes from './routes/trace.js';
import verifyRoutes from './routes/verify.js';

export function createApp() {
  const app = express();
  app.disable('x-powered-by'); // do not advertise the framework
  app.set('trust proxy', 1); // behind Render's proxy, req.ip is the real client IP

  app.use(cors({ origin: config.corsOrigins, credentials: true, exposedHeaders: ['X-Verify-Url'] }));
  app.use(express.json({ limit: '100kb' }));

  app.get('/', (req, res) => res.redirect('/docs'));
  app.use('/docs', swaggerUi.serve, swaggerUi.setup(buildOpenApi(), {
    customSiteTitle: 'AgriTrust API',
    swaggerOptions: { persistAuthorization: true }, // keep the token after a page refresh
  }));

  for (const routes of [healthRoutes, authRoutes, adminRoutes, referenceRoutes, farmRoutes,
    batchRoutes, traceRoutes, shipmentRoutes, certificateRoutes, verifyRoutes, fraudRoutes, caseRoutes, auditRoutes, liveRoutes]) {
    app.use(routes);
  }

  app.use(notFound);
  app.use(errorHandler); // must be last
  return app;
}
