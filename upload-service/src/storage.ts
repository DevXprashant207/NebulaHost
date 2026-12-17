import { PutObjectCommand, S3Client } from "@aws-sdk/client-s3";
import fs from "fs";
import path from "path";
import { UploadConfig } from "./config";

export interface StorageAdapter {
  uploadFile(objectKey: string, localFilePath: string): Promise<void>;
}

export function assertSafeObjectKey(key: string): string {
  const normalized = key.replace(/\\/g, "/").replace(/^\/+/, "");
  if (!normalized || normalized.includes("..") || normalized.includes("\0")) {
    throw new Error(`Unsafe storage object key rejected: ${key}`);
  }
  return normalized;
}

export class S3StorageAdapter implements StorageAdapter {
  private readonly client: S3Client;
  private readonly bucket: string;

  constructor(config: UploadConfig) {
    this.bucket = config.s3Bucket;
    this.client = new S3Client({
      region: config.s3Region,
      endpoint: config.s3Endpoint,
      forcePathStyle: true,
      credentials: {
        accessKeyId: config.s3AccessKeyId,
        secretAccessKey: config.s3SecretAccessKey,
      },
    });
  }

  async uploadFile(objectKey: string, localFilePath: string): Promise<void> {
    const safeKey = assertSafeObjectKey(objectKey);
    const body = await fs.promises.readFile(path.resolve(localFilePath));
    await this.client.send(
      new PutObjectCommand({
        Bucket: this.bucket,
        Key: safeKey,
        Body: body,
      })
    );
  }
}
