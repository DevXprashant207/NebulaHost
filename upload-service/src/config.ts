export interface UploadConfig {
  port: number;
  redisUrl: string;
  s3Bucket: string;
  s3Endpoint: string;
  s3AccessKeyId: string;
  s3SecretAccessKey: string;
  s3Region: string;
  gitCloneTimeoutMs: number;
  rateLimitWindowMs: number;
  rateLimitMax: number;
  maxActiveDeployments: number;
  deployApiKey?: string;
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

export function loadConfig(env: NodeJS.ProcessEnv = process.env): UploadConfig {
  return {
    port: parsePositiveInt(env.PORT, 3000, "PORT"),
    redisUrl: env.REDIS_URL?.trim() || "redis://localhost:6379",
    s3Bucket: env.S3_BUCKET?.trim() || "nebulahost",
    s3Endpoint: requireNonEmpty(env.S3_ENDPOINT, "S3_ENDPOINT"),
    s3AccessKeyId: requireNonEmpty(env.S3_ACCESS_KEY_ID, "S3_ACCESS_KEY_ID"),
    s3SecretAccessKey: requireNonEmpty(env.S3_SECRET_ACCESS_KEY, "S3_SECRET_ACCESS_KEY"),
    s3Region: env.S3_REGION?.trim() || "auto",
    gitCloneTimeoutMs: parsePositiveInt(env.GIT_CLONE_TIMEOUT_MS, 60_000, "GIT_CLONE_TIMEOUT_MS"),
    rateLimitWindowMs: parsePositiveInt(env.RATE_LIMIT_WINDOW_MS, 60_000, "RATE_LIMIT_WINDOW_MS"),
    rateLimitMax: parsePositiveInt(env.RATE_LIMIT_MAX, 20, "RATE_LIMIT_MAX"),
    maxActiveDeployments: parsePositiveInt(
      env.MAX_ACTIVE_DEPLOYMENTS,
      10,
      "MAX_ACTIVE_DEPLOYMENTS"
    ),
    deployApiKey: env.DEPLOY_API_KEY?.trim() || undefined,
  };
}
