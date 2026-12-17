export interface DeployConfig {
  redisUrl: string;
  s3Bucket: string;
  s3Endpoint: string;
  s3AccessKeyId: string;
  s3SecretAccessKey: string;
  s3Region: string;
  buildTimeoutMs: number;
  healthPort: number;
  dockerIsolatedBuild: boolean;
  buildDockerImage: string;
  buildTrustedCacheDir: string;
  maxRetries: number;
}

function parsePositiveInt(raw: string | undefined, fallback: number, name: string): number {
  if (!raw || raw.trim() === "") return fallback;
  const parsed = Number(raw);
  if (!Number.isInteger(parsed) || parsed <= 0) {
    throw new Error(`Invalid integer configuration for ${name}`);
  }
  return parsed;
}

function requireNonEmpty(raw: string | undefined, name: string): string {
  const value = raw?.trim();
  if (!value) {
    throw new Error(`Missing required environment variable: ${name}`);
  }
  return value;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): DeployConfig {
  return {
    redisUrl: env.REDIS_URL?.trim() || "redis://localhost:6379",
    s3Bucket: env.S3_BUCKET?.trim() || "nebulahost",
    s3Endpoint: requireNonEmpty(env.S3_ENDPOINT, "S3_ENDPOINT"),
    s3AccessKeyId: requireNonEmpty(env.S3_ACCESS_KEY_ID, "S3_ACCESS_KEY_ID"),
    s3SecretAccessKey: requireNonEmpty(env.S3_SECRET_ACCESS_KEY, "S3_SECRET_ACCESS_KEY"),
    s3Region: env.S3_REGION?.trim() || "auto",
    buildTimeoutMs: parsePositiveInt(env.BUILD_TIMEOUT_MS, 300_000, "BUILD_TIMEOUT_MS"),
    healthPort: parsePositiveInt(env.HEALTH_PORT, 3002, "HEALTH_PORT"),
    dockerIsolatedBuild: env.DOCKER_ISOLATED_BUILD !== "false",
    buildDockerImage: env.BUILD_DOCKER_IMAGE?.trim() || "node:20-alpine",
    buildTrustedCacheDir: env.BUILD_TRUSTED_CACHE_DIR?.trim() || "/opt/nebulahost-cache/portfolio",
    maxRetries: parsePositiveInt(env.MAX_RETRIES, 2, "MAX_RETRIES"),
  };
}
