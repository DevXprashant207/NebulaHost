import {
  GetObjectCommand,
  ListObjectsV2Command,
  PutObjectCommand,
  S3Client,
} from "@aws-sdk/client-s3";
import fs from "fs";
import path from "path";
import { Readable } from "stream";
import { pipeline } from "stream/promises";
import { DeployConfig } from "./config";

export interface DeployStorageAdapter {
  downloadPrefix(prefix: string, targetDir: string): Promise<number>;
  uploadDirectory(localDir: string, targetPrefix: string): Promise<number>;
}

export function resolveSafeSubpath(baseDir: string, relativePath: string): string {
  const normalized = relativePath.replace(/\\/g, "/").replace(/^\/+/, "");
  if (!normalized || normalized.includes("\0")) {
    throw new Error(`Invalid relative path: ${relativePath}`);
  }
  const resolvedBase = path.resolve(baseDir);
  const resolvedTarget = path.resolve(resolvedBase, normalized);
  if (resolvedTarget !== resolvedBase && !resolvedTarget.startsWith(resolvedBase + path.sep)) {
    throw new Error(`Path traversal attempt rejected: ${relativePath}`);
  }
  return resolvedTarget;
}

export function resolveBuildOutputDir(projectDir: string): string {
  const distDir = path.join(projectDir, "dist");
  if (fs.existsSync(distDir) && fs.statSync(distDir).isDirectory()) {
    return distDir;
  }
  const buildDir = path.join(projectDir, "build");
  if (fs.existsSync(buildDir) && fs.statSync(buildDir).isDirectory()) {
    return buildDir;
  }
  throw new Error("No build output directory (dist or build) found.");
}

export function validateBuiltArtifacts(outputDir: string): string[] {
  const indexPath = path.join(outputDir, "index.html");
  if (!fs.existsSync(indexPath) || !fs.statSync(indexPath).isFile()) {
    throw new Error("Build completed but index.html is missing from build output.");
  }
  return collectRegularFiles(outputDir);
}

function collectRegularFiles(dir: string): string[] {
  const results: string[] = [];
  for (const entry of fs.readdirSync(dir)) {
    const full = path.join(dir, entry);
    const stat = fs.lstatSync(full);
    if (stat.isSymbolicLink()) continue;
    if (stat.isDirectory()) {
      results.push(...collectRegularFiles(full));
    } else if (stat.isFile()) {
      results.push(full);
    }
  }
  return results;
}

export class S3DeployStorageAdapter implements DeployStorageAdapter {
  private readonly client: S3Client;
  private readonly bucket: string;

  constructor(config: DeployConfig) {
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

  async downloadPrefix(prefix: string, targetDir: string): Promise<number> {
    const normalizedPrefix = prefix.endsWith("/") ? prefix : `${prefix}/`;
    let continuationToken: string | undefined;
    let downloadedCount = 0;

    do {
      const list = await this.client.send(
        new ListObjectsV2Command({
          Bucket: this.bucket,
          Prefix: normalizedPrefix,
          ContinuationToken: continuationToken,
        })
      );

      const contents = list.Contents || [];
      await Promise.all(
        contents.map(async (item) => {
          if (!item.Key) return;
          const relative = item.Key.startsWith(normalizedPrefix)
            ? item.Key.slice(normalizedPrefix.length)
            : item.Key;
          if (!relative) return;

          const destPath = resolveSafeSubpath(targetDir, relative);
          await fs.promises.mkdir(path.dirname(destPath), { recursive: true });

          const obj = await this.client.send(
            new GetObjectCommand({
              Bucket: this.bucket,
              Key: item.Key,
            })
          );

          if (!obj.Body) return;
          const bodyStream = obj.Body as Readable;
          await pipeline(bodyStream, fs.createWriteStream(destPath));
          downloadedCount++;
        })
      );

      continuationToken = list.NextContinuationToken;
    } while (continuationToken);

    return downloadedCount;
  }

  async uploadDirectory(localDir: string, targetPrefix: string): Promise<number> {
    const files = validateBuiltArtifacts(localDir);
    const cleanPrefix = targetPrefix.replace(/^\/+|\/+$/g, "");

    await Promise.all(
      files.map(async (file) => {
        const relative = path.relative(localDir, file).replace(/\\/g, "/");
        const key = `${cleanPrefix}/${relative}`;
        const body = await fs.promises.readFile(file);
        await this.client.send(
          new PutObjectCommand({
            Bucket: this.bucket,
            Key: key,
            Body: body,
          })
        );
      })
    );

    return files.length;
  }
}
