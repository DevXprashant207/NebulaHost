import "dotenv/config";
import { createRequestHandlerApp } from "./app";
import { loadConfig } from "./config";
import { createLogger } from "./logger";
import { S3AssetStorageAdapter } from "./storage";

async function bootstrap() {
  const logger = createLogger("request-handler");
  const config = loadConfig();
  const storage = new S3AssetStorageAdapter(config);
  const app = createRequestHandlerApp({ storage, logger });

  const server = app.listen(config.port, () => {
    logger.info("Service listening", { port: config.port });
  });

  const shutdown = (signal: string) => {
    logger.info("Shutting down gracefully", { signal });
    server.close(() => {
      process.exit(0);
    });
  };

  process.on("SIGINT", () => shutdown("SIGINT"));
  process.on("SIGTERM", () => shutdown("SIGTERM"));
}

bootstrap().catch((err) => {
  console.error("Fatal request-handler startup error:", err);
  process.exit(1);
});
