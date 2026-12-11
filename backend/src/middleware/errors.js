// One central place that turns errors into clean JSON responses.
import multer from 'multer';
import { ZodError } from 'zod';
import { config } from '../config.js';

/** Throw this from any route: `throw new HttpError(404, 'Batch not found')`. */
export class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

// PostgreSQL error codes -> HTTP status + message for the client
const PG_ERRORS = {
  42501: [403, "Not allowed: the database's access rules rejected this"], // insufficient_privilege (RLS)
  23505: [409, 'This already exists'], // unique_violation
  23514: [422, 'Invalid data: a database rule was violated'], // check_violation
  23503: [422, 'Refers to something that does not exist'], // foreign_key_violation
  23502: [422, 'A required value is missing'], // not_null_violation
  '22P02': [422, 'A value has the wrong format'], // invalid_text_representation (e.g. bad enum)
};

export function notFound(req, res) {
  res.status(404).json({ detail: `No route for ${req.method} ${req.path}` });
}

// Express recognises an error handler by its 4 arguments
// eslint-disable-next-line no-unused-vars
export function errorHandler(err, req, res, next) {
  if (err instanceof HttpError) {
    return res.status(err.status).json({ detail: err.message });
  }
  if (err instanceof ZodError) {
    return res.status(422).json({
      detail: 'Invalid input',
      errors: err.issues.map((i) => ({ field: i.path.join('.'), message: i.message })),
    });
  }
  if (err instanceof multer.MulterError) {
    const status = err.code === 'LIMIT_FILE_SIZE' ? 413 : 422;
    return res.status(status).json({ detail: status === 413 ? `File larger than ${config.maxUploadMb} MB` : err.message });
  }
  if (err.type === 'entity.parse.failed') {
    return res.status(400).json({ detail: 'Request body is not valid JSON' });
  }
  if (err.code && PG_ERRORS[err.code]) {
    const [status, message] = PG_ERRORS[err.code];
    return res.status(status).json({ detail: message, constraint: err.constraint ?? null });
  }
  console.error(err);
  return res.status(500).json({ detail: 'Internal server error' });
}
