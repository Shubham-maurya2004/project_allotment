import { Injectable, Logger, ServiceUnavailableException } from '@nestjs/common';
import { Client } from 'minio';
import type { Readable } from 'stream';

@Injectable()
export class StorageService {
  private readonly logger = new Logger(StorageService.name);
  private client?: Client;
  private bucketReady?: Promise<void>;
  private readonly bucket = process.env.MINIO_BUCKET || 'project-allocations';

  private getClient() {
    if (this.client) return this.client;
    const endPoint = process.env.MINIO_ENDPOINT;
    const accessKey = process.env.MINIO_ACCESS_KEY;
    const secretKey = process.env.MINIO_SECRET_KEY;
    if (!endPoint || !accessKey || !secretKey) {
      throw new ServiceUnavailableException('File storage is not configured');
    }
    this.client = new Client({
      endPoint,
      port: Number(process.env.MINIO_PORT || 9000),
      useSSL: process.env.MINIO_USE_SSL === 'true',
      accessKey,
      secretKey,
    });
    return this.client;
  }

  private async ensureBucket() {
    if (!this.bucketReady) {
      this.bucketReady = (async () => {
        const client = this.getClient();
        if (!(await client.bucketExists(this.bucket))) {
          await client.makeBucket(this.bucket);
        }
      })();
    }
    try {
      await this.bucketReady;
    } catch (error) {
      this.bucketReady = undefined;
      this.logger.error('MinIO bucket initialization failed', error instanceof Error ? error.stack : undefined);
      throw new ServiceUnavailableException('File storage is unavailable');
    }
  }

  async putObject(key: string, buffer: Buffer, contentType: string) {
    await this.ensureBucket();
    await this.getClient().putObject(this.bucket, key, buffer, buffer.length, { 'Content-Type': contentType });
  }

  async getObject(key: string): Promise<Readable> {
    await this.ensureBucket();
    return this.getClient().getObject(this.bucket, key);
  }

  async removeObject(key: string) {
    await this.ensureBucket();
    await this.getClient().removeObject(this.bucket, key);
  }
}
