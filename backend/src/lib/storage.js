// Where certificate PDFs are kept: a local folder in development, a private S3 bucket in the cloud.
import fs from 'node:fs/promises';
import path from 'node:path';
import { config } from '../config.js';

class LocalStorage {
  constructor(root) {
    this.root = path.resolve(root);
  }

  pathFor(key) {
    const full = path.resolve(this.root, key);
    // Block "../" tricks: the file must stay inside the upload folder
    if (!full.startsWith(this.root + path.sep)) throw new Error('Invalid storage key');
    return full;
  }

  async save(key, data) {
    const full = this.pathFor(key);
    await fs.mkdir(path.dirname(full), { recursive: true });
    await fs.writeFile(full, data);
  }

  load(key) {
    return fs.readFile(this.pathFor(key));
  }
}

class S3Storage {
  constructor(bucket, region) {
    this.bucket = bucket;
    this.region = region;
  }

  async client() {
    // Loaded only when S3 is used, so local development needs no AWS setup
    const s3 = await import('@aws-sdk/client-s3');
    this.s3 ??= { lib: s3, client: new s3.S3Client({ region: this.region }) };
    return this.s3;
  }

  async save(key, data, contentType) {
    const { lib, client } = await this.client();
    await client.send(new lib.PutObjectCommand({
      Bucket: this.bucket, Key: key, Body: data, ContentType: contentType, ServerSideEncryption: 'AES256',
    }));
  }

  async load(key) {
    const { lib, client } = await this.client();
    const res = await client.send(new lib.GetObjectCommand({ Bucket: this.bucket, Key: key }));
    return Buffer.from(await res.Body.transformToByteArray());
  }
}

let storage = null;

export function getStorage() {
  storage ??= config.storageBackend === 's3'
    ? new S3Storage(config.s3Bucket, config.awsRegion)
    : new LocalStorage(config.uploadDir);
  return storage;
}
