// App settings, read from environment variables (or a .env file in the project root).
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';

const BACKEND_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
// Values already in the environment win; then backend/.env, then the root .env
dotenv.config({ path: [path.join(BACKEND_DIR, '.env'), path.join(BACKEND_DIR, '..', '.env')], quiet: true });

const env = process.env;

function normalizeDbUrl(url) {
  // Older .env files used the Python driver prefix; node-postgres wants plain postgresql://
  return url.replace('postgresql+psycopg://', 'postgresql://');
}

export const config = {
  appName: 'AgriTrust API',
  environment: env.ENVIRONMENT || 'development',
  port: Number(env.PORT || 8001),
  databaseUrl: normalizeDbUrl(env.DATABASE_URL || 'postgresql://agri:agri@127.0.0.1:55432/agri_fraud'),
  corsOrigins: (env.CORS_ORIGINS || 'http://localhost:5173').split(',').map((o) => o.trim()).filter(Boolean),
  jwtSecret: env.JWT_SECRET || 'change-me',
  jwtExpiresIn: env.JWT_EXPIRES_IN || '8h',
  frontendUrl: (env.FRONTEND_URL || 'http://localhost:5173').replace(/\/$/, ''),
  storageBackend: env.STORAGE_BACKEND || 'local',
  uploadDir: path.resolve(BACKEND_DIR, env.UPLOAD_DIR || 'uploads'),
  s3Bucket: env.S3_BUCKET || '',
  awsRegion: env.AWS_REGION || 'ap-south-1',
  maxUploadMb: Number(env.MAX_UPLOAD_MB || 10),
  signingKeyPath: path.resolve(BACKEND_DIR, env.SIGNING_KEY_PATH || 'keys/signing_key.pem'),
  signingPrivateKey: env.SIGNING_PRIVATE_KEY || '',
  backendDir: BACKEND_DIR,
  // Login / sign-up / password-change limits (off in the test suite, which logs in hundreds of times)
  rateLimitEnabled: (env.RATE_LIMIT || (env.ENVIRONMENT === 'test' ? 'off' : 'on')) !== 'off',
};

config.isProduction = config.environment === 'production';

if (config.isProduction && ['change-me', ''].includes(config.jwtSecret)) {
  throw new Error('JWT_SECRET must be set to a long random value in production');
}
