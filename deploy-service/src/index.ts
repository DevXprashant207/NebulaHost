import "dotenv/config";
import http from "http";
import path from "path";
import { createClient } from "redis";
import { DockerBuildRunner } from "./builder";
import { loadConfig } from "./config";
import { createLogger } from "./logger";
import { S3DeployStorageAdapter } from "./storage";
import { DeploymentStatus, processDeployment } from "./worker";

async function main() {
  const logger = createLogger("deploy-service");
  const config = loadConfig();

  const subscriber = createClient({ url: config.redisUrl });
  const publisher = createClient({ url: config.redisUrl });
  const onRedisError = (label: string) => (err: unknown) => {
    logger.error("Redis client error", {
      client: label,
      error: err instanceof Error ? err.message : "Unknown error",
    });
  };
  subscriber.on("error", onRedisError("subscriber"));
  publisher.on("error", onRedisError("publisher"));
  await subscriber.connect();
  await publisher.connect();

  const storage = new S3DeployStorageAdapter(config);
  if (!config.dockerIsolatedBuild) {
    throw new Error("Unisolated builds are disabled. Set DOCKER_ISOLATED_BUILD=true.");
  }
  const builder = new DockerBuildRunner(config.buildDockerImage, config.buildTrustedCacheDir);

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
    if (shuttingDown) return;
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
    buildTimeoutMs: config.buildTimeoutMs,
  });

  const workDir = path.join(__dirname, "output");

  // A single worker owns this processing list. Recover jobs left by a process crash.
  const stranded = await publisher.lRange("build-processing", 0, -1);
  for (const id of stranded) {
    await publisher.lRem("build-processing", 1, id);
    const currentStatus = await publisher.hGet("status", id);
    if (currentStatus === "deployed") {
      logger.info("Removed deployed deployment from processing queue", { deploymentId: id });
      continue;
    }
    // Mark failed/dead-letter style recovery as 'uploaded' so it is picked up again cleanly.
    // This is safe because only this worker consumes build-processing on startup.
    await publisher.hSet("status", id, "uploaded");
    await publisher.lPush("build-queue", id);
    logger.warn("Recovered stranded deployment from processing queue", {
      deploymentId: id,
      previousStatus: currentStatus || "unknown",
    });
  }

  while (!shuttingDown) {
    let claimedId: string | null = null;
    try {
      // Atomic claim with a dedicated short poll. node-redis 4.6 blocking commands on an
      // isolated connection can leave a job moved to build-processing without resolving the
      // promise; polling with LMOVE avoids that failure mode while preserving single-worker
      // ownership and FIFO ordering.
      claimedId = await publisher.lMove("build-queue", "build-processing", "RIGHT", "LEFT");
      if (!claimedId) {
        await new Promise((resolve) => setTimeout(resolve, 500));
        continue;
      }
      logger.info("Claimed deployment from queue", { deploymentId: claimedId });

      await processDeployment(claimedId, {
        storage,
        builder,
        statusStore,
        logger,
        workDir,
        buildTimeoutMs: config.buildTimeoutMs,
        maxRetries: config.maxRetries,
      });
    } catch (err) {
      if (!shuttingDown) {
        logger.error("Worker loop error", {
          deploymentId: claimedId || undefined,
          error: err instanceof Error ? err.message : "Unknown error",
        });
      }
      // Avoid hot-looping on persistent Redis/infra errors.
      if (!shuttingDown) await new Promise((resolve) => setTimeout(resolve, 2000));
    } finally {
      if (claimedId) {
        try {
          await publisher.lRem("build-processing", 1, claimedId);
        } catch (cleanupErr) {
          logger.error("Failed to remove deployment from processing queue", {
            deploymentId: claimedId,
            error: cleanupErr instanceof Error ? cleanupErr.message : "Unknown error",
          });
        }
      }
    }
  }
}

main().catch((err) => {
  console.error("Fatal deploy-service error:", err);
  process.exit(1);
});
