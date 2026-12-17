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
  githubClientId: string;
  githubClientSecret: string;
  githubCallbackUrl: string;
  appOrigin: string;
  sessionTtlSeconds: number;
  adminGithubIds: ReadonlySet<string>;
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
  const appOrigin = requireNonEmpty(env.APP_ORIGIN, "APP_ORIGIN");
  const callbackUrl = requireNonEmpty(env.GITHUB_CALLBACK_URL, "GITHUB_CALLBACK_URL");
  const parsedOrigin = new URL(appOrigin);
  if (parsedOrigin.origin !== appOrigin || !["http:", "https:"].includes(parsedOrigin.protocol)) {
    throw new Error("APP_ORIGIN must be a complete origin without a path");
  }
  if (callbackUrl !== `${appOrigin}/api/auth/github/callback`) {
    throw new Error("GITHUB_CALLBACK_URL must exactly match APP_ORIGIN/api/auth/github/callback");
  }
  if (parsedOrigin.protocol !== "https:" && parsedOrigin.hostname !== "localhost" && parsedOrigin.hostname !== "127.0.0.1") {
    throw new Error("HTTPS is required outside local development");
  }
  const adminGithubIds = new Set((env.ADMIN_GITHUB_IDS || "").split(",").map(id => id.trim()).filter(Boolean));
  if ([...adminGithubIds].some(id => !/^[1-9][0-9]*$/.test(id))) {
    throw new Error("ADMIN_GITHUB_IDS must contain numeric GitHub user IDs");
  }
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
    githubClientId: requireNonEmpty(env.GITHUB_CLIENT_ID, "GITHUB_CLIENT_ID"),
    githubClientSecret: requireNonEmpty(env.GITHUB_CLIENT_SECRET, "GITHUB_CLIENT_SECRET"),
    githubCallbackUrl: callbackUrl,
    appOrigin,
    sessionTtlSeconds: parsePositiveInt(env.SESSION_TTL_SECONDS, 604_800, "SESSION_TTL_SECONDS"),
    adminGithubIds,
  };
}
