import * as fs from 'fs';
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { Readable } from 'node:stream';
import * as os from 'os';
import * as path from 'path';

import {
  S3Client,
  PutObjectCommand,
  GetObjectCommand,
  HeadObjectCommand,
  DeleteObjectCommand,
} from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { Injectable, Inject } from '@nestjs/common';

import { readStatementStream, validateStatementSize } from './statement-upload';
import { AppConfigService } from '../config/config.service';

export interface PutObjectOptions {
  contentType?: string;
  metadata?: Record<string, string>;
}

export interface IObjectStorage {
  putObject(key: string, data: Buffer | Uint8Array, options?: PutObjectOptions): Promise<void>;
  getObject(key: string, statementUpload?: boolean): Promise<Buffer>;
  hasObject(key: string): Promise<boolean>;
  getObjectSize?(key: string): Promise<number | null>;
  deleteObject(key: string): Promise<void>;
  getPresignedUrl(key: string, expiresInSeconds?: number): Promise<string>;
  getPresignedUploadUrl(
    key: string,
    contentType: string,
    expiresInSeconds?: number,
  ): Promise<string>;
}

export const OBJECT_STORAGE_TOKEN = Symbol('IObjectStorage');

@Injectable()
export class MemoryStorageService implements IObjectStorage {
  private readonly store = new Map<
    string,
    { data: Buffer; contentType?: string; metadata?: Record<string, string> }
  >();
  private readonly diskBaseDir: string;
  private readonly localSigningSecret = randomBytes(32);

  constructor(
    @Inject(AppConfigService)
    private readonly config?: AppConfigService,
  ) {
    this.diskBaseDir = path.join(os.tmpdir(), 'agentic_storage');
    try {
      if (!fs.existsSync(this.diskBaseDir)) {
        fs.mkdirSync(this.diskBaseDir, { recursive: true });
      }
    } catch {
      // Fallback if permissions restrict
    }
  }

  private getDiskPath(key: string): string {
    const safeKey = key.replace(/[^a-zA-Z0-9_./-]/g, '_');
    return path.join(this.diskBaseDir, safeKey);
  }

  async putObject(
    key: string,
    data: Buffer | Uint8Array,
    options?: PutObjectOptions,
  ): Promise<void> {
    const buf = Buffer.isBuffer(data) ? data : Buffer.from(data);
    this.store.set(key, {
      data: buf,
      contentType: options?.contentType,
      metadata: options?.metadata,
    });

    try {
      const diskPath = this.getDiskPath(key);
      const dir = path.dirname(diskPath);
      if (!fs.existsSync(dir)) {
        fs.mkdirSync(dir, { recursive: true });
      }
      fs.writeFileSync(diskPath, buf);
    } catch {
      // Non-fatal if ephemeral disk is unwritable
    }
  }

  async getObject(key: string, statementUpload = false): Promise<Buffer> {
    const item = this.store.get(key);
    if (item) {
      if (statementUpload) {
        validateStatementSize(item.data.length);
      }
      return item.data;
    }

    try {
      const diskPath = this.getDiskPath(key);
      if (fs.existsSync(diskPath)) {
        if (statementUpload) {
          validateStatementSize(fs.statSync(diskPath).size);
          return await readStatementStream(fs.createReadStream(diskPath));
        }
        const fileBuf = fs.readFileSync(diskPath);
        this.store.set(key, { data: fileBuf });
        return fileBuf;
      }
    } catch (error) {
      if (statementUpload) {
        throw error;
      }
      // Disk lookup failed, fall through
    }

    throw new Error(`Object not found in memory or disk storage: ${key}`);
  }

  async hasObject(key: string): Promise<boolean> {
    if (this.store.has(key)) {
      return true;
    }
    try {
      return fs.existsSync(this.getDiskPath(key));
    } catch {
      return false;
    }
  }

  async getObjectSize(key: string): Promise<number | null> {
    const item = this.store.get(key);
    if (item) {
      return item.data.length;
    }
    try {
      const diskPath = this.getDiskPath(key);
      return fs.existsSync(diskPath) ? fs.statSync(diskPath).size : null;
    } catch {
      return null;
    }
  }

  async deleteObject(key: string): Promise<void> {
    this.store.delete(key);
    try {
      const diskPath = this.getDiskPath(key);
      if (fs.existsSync(diskPath)) {
        fs.unlinkSync(diskPath);
      }
    } catch {
      // Ignored if file does not exist
    }
  }

  private getBaseUrl(): string {
    const publicUrl =
      this.config?.get('BACKEND_URL') ||
      this.config?.get('RENDER_EXTERNAL_URL') ||
      process.env.BACKEND_URL ||
      process.env.RENDER_EXTERNAL_URL;
    if (publicUrl) {
      return publicUrl.replace(/\/+$/, '');
    }
    const port = this.config?.get('PORT') || 4000;
    return `http://localhost:${port}`;
  }

  private signLocalUrl(
    action: 'upload' | 'download',
    key: string,
    expiry: number,
    mimeType: string,
  ): Buffer {
    return createHmac('sha256', this.localSigningSecret)
      .update(JSON.stringify([action, key, expiry, mimeType]))
      .digest();
  }

  verifyLocalUrl(
    action: 'upload' | 'download',
    key: string,
    expiry: string,
    signature: string,
    mimeType = '',
  ): boolean {
    if (typeof expiry !== 'string' || typeof signature !== 'string') {
      return false;
    }
    const expiresAt = Number(expiry);
    if (
      !Number.isSafeInteger(expiresAt) ||
      Date.now() >= expiresAt ||
      !/^[a-f0-9]{64}$/.test(signature)
    ) {
      return false;
    }
    return timingSafeEqual(
      Buffer.from(signature, 'hex'),
      this.signLocalUrl(action, key, expiresAt, mimeType),
    );
  }

  private localUrl(
    action: 'upload' | 'download',
    key: string,
    expiresInSeconds: number,
    mimeType = '',
  ): string {
    const expiry = Date.now() + expiresInSeconds * 1000;
    const signature = this.signLocalUrl(action, key, expiry, mimeType).toString('hex');
    return `${this.getBaseUrl()}/storage/${action}/${encodeURIComponent(key)}?expiry=${expiry}&signature=${signature}`;
  }

  async getPresignedUrl(key: string, expiresInSeconds = 900): Promise<string> {
    return this.localUrl('download', key, expiresInSeconds);
  }

  async getPresignedUploadUrl(
    key: string,
    contentType: string,
    expiresInSeconds = 900,
  ): Promise<string> {
    return this.localUrl('upload', key, expiresInSeconds, contentType);
  }

  clear(): void {
    this.store.clear();
  }
}

@Injectable()
export class S3StorageService implements IObjectStorage {
  private readonly client: S3Client;
  private readonly bucket: string;

  constructor(@Inject(AppConfigService) private readonly config: AppConfigService) {
    this.bucket = this.config.get('S3_BUCKET') || 'uploads';
    const endpoint =
      this.config.get('S3_ENDPOINT') || this.config.get('AWS_ENDPOINT_URL_S3') || undefined;
    const region =
      this.config.get('S3_REGION') || this.config.get('AWS_REGION') || 'ap-southeast-1';
    const accessKeyId = this.config.get('S3_ACCESS_KEY') || this.config.get('AWS_ACCESS_KEY_ID');
    const secretAccessKey =
      this.config.get('S3_SECRET_KEY') || this.config.get('AWS_SECRET_ACCESS_KEY');

    this.client = new S3Client({
      region,
      endpoint,
      credentials:
        accessKeyId && secretAccessKey
          ? {
              accessKeyId,
              secretAccessKey,
            }
          : undefined,
      forcePathStyle: true, // Required for Neon Object Storage & MinIO path-style addressing
    });
  }

  async putObject(
    key: string,
    data: Buffer | Uint8Array,
    options?: PutObjectOptions,
  ): Promise<void> {
    const body = Buffer.isBuffer(data) ? data : Buffer.from(data);
    const command = new PutObjectCommand({
      Bucket: this.bucket,
      Key: key,
      Body: body,
      ContentType: options?.contentType,
      Metadata: options?.metadata,
    });
    await this.client.send(command);
  }

  async getObject(key: string, statementUpload = false): Promise<Buffer> {
    const command = new GetObjectCommand({
      Bucket: this.bucket,
      Key: key,
    });
    const response = await this.client.send(command);
    if (!response.Body) {
      throw new Error(`Empty body returned for object: ${key}`);
    }
    if (statementUpload) {
      const body = response.Body;
      if (!(body instanceof Readable)) {
        throw new Error('Expected a readable statement object');
      }
      try {
        // Missing length header is unknown, not empty: the stream
        // read below still stops a truly empty file friendly.
        if (typeof response.ContentLength === 'number') {
          validateStatementSize(response.ContentLength);
        }
        return await readStatementStream(body);
      } finally {
        body.destroy();
      }
    }
    const bytes = await response.Body.transformToByteArray();
    return Buffer.from(bytes);
  }

  async hasObject(key: string): Promise<boolean> {
    try {
      const command = new HeadObjectCommand({
        Bucket: this.bucket,
        Key: key,
      });
      await this.client.send(command);
      return true;
    } catch (err: unknown) {
      if (
        err &&
        typeof err === 'object' &&
        ('name' in err || '$metadata' in err) &&
        ((err as { name?: string }).name === 'NotFound' ||
          (err as { $metadata?: { httpStatusCode?: number } }).$metadata?.httpStatusCode === 404)
      ) {
        return false;
      }
      throw err;
    }
  }

  async getObjectSize(key: string): Promise<number | null> {
    try {
      const response = await this.client.send(
        new HeadObjectCommand({ Bucket: this.bucket, Key: key }),
      );
      return response.ContentLength ?? null;
    } catch (err: unknown) {
      if (
        err &&
        typeof err === 'object' &&
        ((err as { name?: string }).name === 'NotFound' ||
          (err as { $metadata?: { httpStatusCode?: number } }).$metadata?.httpStatusCode === 404)
      ) {
        return null;
      }
      throw err;
    }
  }

  async deleteObject(key: string): Promise<void> {
    const command = new DeleteObjectCommand({
      Bucket: this.bucket,
      Key: key,
    });
    await this.client.send(command);
  }

  async getPresignedUrl(key: string, expiresInSeconds = 900): Promise<string> {
    const command = new GetObjectCommand({
      Bucket: this.bucket,
      Key: key,
    });
    return await getSignedUrl(this.client, command, { expiresIn: expiresInSeconds });
  }

  async getPresignedUploadUrl(
    key: string,
    contentType: string,
    expiresInSeconds = 900,
  ): Promise<string> {
    const command = new PutObjectCommand({
      Bucket: this.bucket,
      Key: key,
      ContentType: contentType,
    });
    return await getSignedUrl(this.client, command, { expiresIn: expiresInSeconds });
  }
}
