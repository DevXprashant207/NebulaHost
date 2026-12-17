import cors from "cors";
import express, { Express, NextFunction, Request, Response } from "express";
import fs from "fs";
import path from "path";
import { UploadConfig } from "./config";
import { collectFiles, RepoCloner } from "./git";
import { Logger } from "./logger";
import { QueueAdapter } from "./queue";
import { createAuthMiddleware, createRateLimiter } from "./rateLimit";
import { StorageAdapter } from "./storage";
import {
  generateDeploymentId,
  validateDeploymentId,
  validateGitHubRepoUrl,
  ValidationError,
} from "./validation";

export interface UploadAppDeps {
  config: UploadConfig;
  storage: StorageAdapter;
  queue: QueueAdapter;
  cloneRepo: RepoCloner;
  logger: Logger;
  workDir?: string;
}

export function createUploadApp(deps: UploadAppDeps): Express {
  const { config, storage, queue, cloneRepo, logger } = deps;
  const baseWorkDir = deps.workDir || path.join(__dirname, "output");

  const app = express();
  app.disable("x-powered-by");
  app.use(cors());
  app.use(express.json({ limit: "32kb" }));

  app.use((_req, res, next) => {
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("X-Frame-Options", "DENY");
    res.setHeader("Referrer-Policy", "no-referrer");
    next();
  });

  app.get("/health", (_req, res) => {
    res.json({ status: "ok", service: "upload-service" });
  });

  app.get("/ready", async (_req, res) => {
    try {
      const ok = await queue.ping();
      if (!ok) {
        return res.status(503).json({ status: "unready" });
      }
      return res.json({ status: "ready" });
    } catch {
      return res.status(503).json({ status: "unready" });
    }
  });

  const rateLimiter = createRateLimiter({
    windowMs: config.rateLimitWindowMs,
    max: config.rateLimitMax,
  });
  const authMiddleware = createAuthMiddleware(config.deployApiKey);

  app.post("/deploy", rateLimiter, authMiddleware, async (req: Request, res: Response, next: NextFunction) => {
    let repoUrl: string;
    try {
      repoUrl = validateGitHubRepoUrl(req.body?.repoUrl);
    } catch (err) {
      return next(err);
    }

    const acquired = await queue.acquireConcurrencySlot(config.maxActiveDeployments);
    if (!acquired) {
      return res.status(429).json({
        error: "Maximum concurrent deployments reached. Please retry in a moment.",
      });
    }

    const id = generateDeploymentId();
    const outputDir = path.join(baseWorkDir, id);

    try {
      logger.info("Starting deployment upload", { deploymentId: id, repoUrl });
      await queue.setStatus(id, "uploading");
      await cloneRepo(repoUrl, outputDir, config.gitCloneTimeoutMs);

      const files = collectFiles(outputDir);
      if (files.length === 0) {
        throw new ValidationError("Cloned repository contains no deployable files.");
      }

      await Promise.all(
        files.map((file) => {
          const relative = path.relative(outputDir, file).replace(/\\/g, "/");
          return storage.uploadFile(`output/${id}/${relative}`, file);
        })
      );

      await queue.enqueueBuild(id);
      await queue.setStatus(id, "uploaded");
      logger.info("Repository uploaded and queued", { deploymentId: id, fileCount: files.length });

      return res.json({ id });
    } catch (err) {
      logger.error("Deployment upload failed", {
        deploymentId: id,
        error: err instanceof Error ? err.message : "Unknown error",
      });
      await queue.setStatus(id, "failed").catch(() => {});
      return next(err);
    } finally {
      fs.rmSync(outputDir, { recursive: true, force: true });
      await queue.releaseConcurrencySlot().catch(() => {});
    }
  });

  app.get("/status", async (req: Request, res: Response, next: NextFunction) => {
    try {
      const id = validateDeploymentId(req.query.id);
      const status = await queue.getStatus(id);
      return res.json({ status });
    } catch (err) {
      return next(err);
    }
  });

  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    if (err instanceof ValidationError) {
      return res.status(err.statusCode).json({ error: err.message });
    }
    const message = err instanceof Error ? err.message : "Internal server error";
    logger.error("Unhandled request error", { error: message });
    return res.status(500).json({ error: message });
  });

  return app;
}
