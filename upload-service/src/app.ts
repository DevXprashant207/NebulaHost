import express, { Express, NextFunction, Request, Response } from "express";
import fs from "fs";
import path from "path";
import { AuthStore, GithubUser, clearSessionCookie, clearStateCookie, isAdmin, newToken, readCookie, setSessionCookie, setStateCookie } from "./auth";
import { UploadConfig } from "./config";
import { collectFiles, RepoCloner } from "./git";
import { OAuthClient, newVerifier } from "./githubOAuth";
import { Logger } from "./logger";
import { QueueAdapter } from "./queue";
import { StorageAdapter } from "./storage";
import { generateDeploymentId, validateDeploymentId, validateGitHubRepoUrl, ValidationError } from "./validation";

export interface UploadAppDeps {
  config: UploadConfig;
  storage: StorageAdapter;
  queue: QueueAdapter;
  authStore: AuthStore;
  oauthClient: OAuthClient;
  cloneRepo: RepoCloner;
  logger: Logger;
  workDir?: string;
}

const asyncRoute = (handler: (req: Request, res: Response) => Promise<unknown>) =>
  (req: Request, res: Response, next: NextFunction): void => { void handler(req, res).catch(next); };

export function createUploadApp(deps: UploadAppDeps): Express {
  const { config, storage, queue, authStore, oauthClient, cloneRepo, logger } = deps;
  const baseWorkDir = deps.workDir || path.join(__dirname, "output");
  const secureCookies = config.appOrigin.startsWith("https://");
  const app = express();
  app.disable("x-powered-by");
  app.use(express.json({ limit: "32kb" }));
  app.use((_req, res, next) => {
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("X-Frame-Options", "DENY");
    res.setHeader("Referrer-Policy", "no-referrer");
    res.setHeader("Cache-Control", "no-store");
    next();
  });

  const requireOrigin = (req: Request, res: Response, next: NextFunction): void => {
    if (req.get("origin") !== config.appOrigin) {
      res.status(403).json({ error: "Invalid request origin" });
      return;
    }
    next();
  };
  const authenticated = (req: Request, res: Response, next: NextFunction): void => {
    const token = readCookie(req, "nh_session");
    if (!token) { res.status(401).json({ error: "Sign in with GitHub to continue" }); return; }
    void authStore.getSession(token).then(user => {
      if (!user) { res.status(401).json({ error: "Sign in with GitHub to continue" }); return; }
      res.locals.user = user;
      next();
    }).catch(next);
  };

  app.get("/health", (_req, res) => res.json({ status: "ok", service: "upload-service" }));
  app.get("/ready", asyncRoute(async (_req, res) => {
    const ok = await queue.ping();
    res.status(ok ? 200 : 503).json({ status: ok ? "ready" : "unready" });
  }));

  app.get("/auth/github", asyncRoute(async (_req, res) => {
    const state = newToken();
    const verifier = newVerifier();
    await authStore.saveOAuthState(state, verifier);
    setStateCookie(res, state, secureCookies);
    res.redirect(302, oauthClient.authorizationUrl(state, verifier));
  }));
  app.get("/auth/github/callback", asyncRoute(async (req, res) => {
    const state = typeof req.query.state === "string" ? req.query.state : "";
    const code = typeof req.query.code === "string" ? req.query.code : "";
    const cookieState = readCookie(req, "nh_oauth_state");
    clearStateCookie(res, secureCookies);
    if (!state || !code || !cookieState || state !== cookieState) {
      res.status(400).send("Invalid OAuth callback"); return;
    }
    const verifier = await authStore.consumeOAuthState(state);
    if (!verifier) { res.status(400).send("Expired OAuth callback"); return; }
    let user: GithubUser;
    try { user = await oauthClient.exchangeCode(code, verifier); }
    catch (err) {
      logger.error("GitHub OAuth exchange failed", { error: err instanceof Error ? err.message : "Unknown error" });
      res.status(502).send("GitHub sign-in failed"); return;
    }
    const oldToken = readCookie(req, "nh_session");
    if (oldToken) await authStore.deleteSession(oldToken);
    const token = newToken();
    await authStore.createSession(token, user, config.sessionTtlSeconds);
    setSessionCookie(res, token, secureCookies, config.sessionTtlSeconds);
    res.redirect(302, `${config.appOrigin}/`);
  }));
  app.get("/auth/me", authenticated, (req, res) => {
    const user = res.locals.user as GithubUser;
    res.json({ id: user.id, login: user.login, isAdmin: isAdmin(user, config.adminGithubIds) });
  });
  app.post("/auth/logout", requireOrigin, asyncRoute(async (req, res) => {
    const token = readCookie(req, "nh_session");
    if (token) await authStore.deleteSession(token);
    clearSessionCookie(res, secureCookies);
    res.status(204).end();
  }));

  app.post("/deploy", requireOrigin, authenticated, asyncRoute(async (req, res) => {
    const user = res.locals.user as GithubUser;
    const count = await authStore.takeRateLimit(user.id, config.rateLimitWindowMs);
    if (count > config.rateLimitMax) {
      res.setHeader("Retry-After", String(Math.ceil(config.rateLimitWindowMs / 1000)));
      res.status(429).json({ error: "Deployment limit reached. Please try again later." });
      return;
    }
    const repoUrl = validateGitHubRepoUrl(req.body?.repoUrl);
    const acquired = await queue.acquireConcurrencySlot(config.maxActiveDeployments);
    if (!acquired) {
      res.status(429).json({ error: "Maximum concurrent deployments reached. Please retry in a moment." });
      return;
    }
    const id = generateDeploymentId();
    const outputDir = path.join(baseWorkDir, id);
    let ownerRecorded = false;
    try {
      await authStore.setOwner(id, user.id);
      ownerRecorded = true;
      logger.info("Starting deployment upload", { deploymentId: id, ownerId: user.id, repoUrl });
      await queue.setStatus(id, "uploading");
      await cloneRepo(repoUrl, outputDir, config.gitCloneTimeoutMs);
      const files = collectFiles(outputDir);
      if (files.length === 0) throw new ValidationError("Cloned repository contains no deployable files.");
      await Promise.all(files.map(file => {
        const relative = path.relative(outputDir, file).replace(/\\/g, "/");
        return storage.uploadFile(`output/${id}/${relative}`, file);
      }));
      await queue.setStatus(id, "uploaded");
      await queue.enqueueBuild(id);
      logger.info("Repository uploaded and queued", { deploymentId: id, fileCount: files.length });
      res.json({ id });
    } catch (err) {
      logger.error("Deployment upload failed", { deploymentId: id, error: err instanceof Error ? err.message : "Unknown error" });
      if (ownerRecorded) await queue.setStatus(id, "failed").catch(() => {});
      throw err;
    } finally {
      fs.rmSync(outputDir, { recursive: true, force: true });
      await queue.releaseConcurrencySlot().catch(() => {});
    }
  }));

  app.get("/status", authenticated, asyncRoute(async (req, res) => {
    const id = validateDeploymentId(req.query.id);
    const user = res.locals.user as GithubUser;
    const owner = await authStore.getOwner(id);
    if (!owner || (owner !== user.id && !isAdmin(user, config.adminGithubIds))) {
      res.status(404).json({ error: "Deployment not found" }); return;
    }
    res.json({ status: await queue.getStatus(id) });
  }));

  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    if (err instanceof ValidationError) return res.status(err.statusCode).json({ error: err.message });
    logger.error("Unhandled request error", { error: err instanceof Error ? err.message : "Unknown error" });
    return res.status(500).json({ error: "Internal server error" });
  });
  return app;
}
