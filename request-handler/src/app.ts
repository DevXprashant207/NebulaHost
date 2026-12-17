import express, { Express, Request, Response } from "express";
import path from "path";
import { Logger } from "./logger";
import { getContentType } from "./mime";
import { extractDeploymentId, sanitizeRequestPath } from "./routing";
import { AssetNotFoundError, AssetStorageAdapter } from "./storage";

export interface RequestHandlerDeps {
  storage: AssetStorageAdapter;
  logger: Logger;
}

export function createRequestHandlerApp(deps: RequestHandlerDeps): Express {
  const { storage, logger } = deps;
  const app = express();
  app.disable("x-powered-by");

  app.use((_req, res, next) => {
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("X-Frame-Options", "SAMEORIGIN");
    res.setHeader("Referrer-Policy", "strict-origin-when-cross-origin");
    res.setHeader("Cross-Origin-Opener-Policy", "same-origin");
    next();
  });

  app.get("/health", (req: Request, res: Response, next) => {
    const id = extractDeploymentId(req.hostname);
    if (!id) {
      return res.json({ status: "ok", service: "request-handler" });
    }
    return next();
  });

  app.get("/*", async (req: Request, res: Response) => {
    const id = extractDeploymentId(req.hostname);
    if (!id) {
      return res
        .status(400)
        .send("Missing or invalid deployment subdomain (expected http://<id>.localhost:3001/)");
    }

    const safePath = sanitizeRequestPath(req.path);
    if (!safePath) {
      return res.status(400).send("Invalid asset path");
    }

    const key = `dist/${id}${safePath}`;
    try {
      const body = await storage.getObject(key);
      res.setHeader("Content-Type", getContentType(safePath));
      return res.send(body);
    } catch (err: any) {
      const isNotFound = err instanceof AssetNotFoundError || err?.code === "NoSuchKey";

      if (isNotFound && !path.posix.extname(safePath)) {
        try {
          const fallback = await storage.getObject(`dist/${id}/index.html`);
          res.setHeader("Content-Type", "text/html; charset=utf-8");
          return res.send(fallback);
        } catch {
          return res.status(404).send("Deployment not found");
        }
      }

      if (isNotFound) {
        return res.status(404).send("File not found");
      }

      logger.error("Failed to fetch deployment asset", {
        deploymentId: id,
        path: safePath,
        error: err instanceof Error ? err.message : "Unknown error",
      });

      const isUnauthorized = err?.$metadata?.httpStatusCode === 401 || err?.name === "Unauthorized";
      return res
        .status(500)
        .send(
          isUnauthorized
            ? "Storage authentication failed. Check S3/R2 credentials in request-handler/.env."
            : "Failed to fetch deployment asset."
        );
    }
  });

  return app;
}
