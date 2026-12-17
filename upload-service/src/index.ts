import "dotenv/config";
import { createUploadApp } from "./app";
import { loadConfig } from "./config";
import { cloneRepository } from "./git";
import { createLogger } from "./logger";
import { RedisQueueAdapter } from "./queue";
import { S3StorageAdapter } from "./storage";

async function bootstrap() {
  const logger = createLogger("upload-service");
  const config = loadConfig();
  const queue = new RedisQueueAdapter(config.redisUrl);
  await queue.connect();

  const storage = new S3StorageAdapter(config);
  const app = createUploadApp({
    config,
    storage,
    queue,
    cloneRepo: cloneRepository,
    logger,
  });

  const server = app.listen(config.port, () => {
    logger.info("Service listening", { port: config.port });
  });

  const shutdown = async (signal: string) => {
    logger.info("Shutting down gracefully", { signal });
    server.close(async () => {
      await queue.close().catch(() => {});
      process.exit(0);
    });
  };

  process.on("SIGINT", () => void shutdown("SIGINT"));
  process.on("SIGTERM", () => void shutdown("SIGTERM"));
}

bootstrap().catch((err) => {
  console.error("Fatal startup error:", err);
  process.exit(1);
});
