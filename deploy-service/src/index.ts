import "dotenv/config";
import http from "http";
import path from "path";
import { commandOptions, createClient } from "redis";
import { DockerBuildRunner, LocalBuildRunner } from "./builder";
import { loadConfig } from "./config";
import { createLogger } from "./logger";
import { S3DeployStorageAdapter } from "./storage";
import { DeploymentStatus, processDeployment } from "./worker";

async function main() {
  const logger = createLogger("deploy-service");
  const config = loadConfig();

  const subscriber = createClient({ url: config.redisUrl });
  const publisher = createClient({ url: config.redisUrl });
  await subscriber.connect();
  await publisher.connect();

  const storage = new S3DeployStorageAdapter(config);
  const builder = config.dockerIsolatedBuild
    ? new DockerBuildRunner(config.buildDockerImage)
    : new LocalBuildRunner();

  const statusStore = {
    setStatus: async (id: string, status: DeploymentStatus) => {
      await publisher.hSet("status", id, status);
    },
  };

  let shuttingDown = false;

  const healthServer = http.createServer(async (req, res) => {
    if (req.url === "/health") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ status: shuttingDown ? "stopping" : "ok", service: "deploy-service" }));
      return;
    }
    if (req.url === "/ready") {
      try {
        const pong = await publisher.ping();
        res.writeHead(pong === "PONG" ? 200 : 503, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ status: pong === "PONG" ? "ready" : "unready" }));
      } catch {
        res.writeHead(503, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ status: "unready" }));
      }
      return;
    }
    res.writeHead(404);
    res.end();
  });

  healthServer.listen(config.healthPort, () => {
    logger.info("Health endpoint listening", { port: config.healthPort });
  });

  const shutdown = async (signal: string) => {
    logger.info("Shutting down deploy-service", { signal });
    shuttingDown = true;
    healthServer.close();
    await subscriber.quit().catch(() => {});
    await publisher.quit().catch(() => {});
    process.exit(0);
  };

  process.on("SIGINT", () => void shutdown("SIGINT"));
  process.on("SIGTERM", () => void shutdown("SIGTERM"));

  logger.info("Listening on build-queue", {
    isolatedDocker: config.dockerIsolatedBuild,
  });

  const workDir = path.join(__dirname, "output");

  while (!shuttingDown) {
    try {
      const res = await subscriber.brPop(commandOptions({ isolated: true }), "build-queue", 0);
      if (!res) continue;

      await processDeployment(res.element, {
        storage,
        builder,
        statusStore,
        logger,
        workDir,
        buildTimeoutMs: config.buildTimeoutMs,
        maxRetries: config.maxRetries,
      }).catch(() => {
        // Error already logged and status marked failed inside processDeployment
      });
    } catch (err) {
      if (!shuttingDown) {
        logger.error("Worker loop error", {
          error: err instanceof Error ? err.message : "Unknown error",
        });
      }
    }
  }
}

main().catch((err) => {
  console.error("Fatal deploy-service error:", err);
  process.exit(1);
});
