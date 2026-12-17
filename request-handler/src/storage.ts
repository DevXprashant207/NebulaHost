import { GetObjectCommand, S3Client } from "@aws-sdk/client-s3";
import { RequestHandlerConfig } from "./config";

export interface AssetStorageAdapter {
  getObject(key: string): Promise<Buffer>;
}

export class AssetNotFoundError extends Error {
  readonly code = "NoSuchKey";
  constructor(key: string) {
    super(`Asset not found: ${key}`);
    this.name = "AssetNotFoundError";
  }
}

export class S3AssetStorageAdapter implements AssetStorageAdapter {
  private readonly client: S3Client;
  private readonly bucket: string;

  constructor(config: RequestHandlerConfig) {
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

  async getObject(key: string): Promise<Buffer> {
    try {
      const response = await this.client.send(
        new GetObjectCommand({
          Bucket: this.bucket,
          Key: key,
        })
      );

      if (!response.Body) {
        throw new AssetNotFoundError(key);
      }

      const bytes = await response.Body.transformToByteArray();
      return Buffer.from(bytes);
    } catch (err: any) {
      if (err?.name === "NoSuchKey" || err?.$metadata?.httpStatusCode === 404) {
        throw new AssetNotFoundError(key);
      }
      throw err;
    }
  }
}
