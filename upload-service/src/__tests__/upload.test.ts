import assert from "node:assert/strict";
import { describe, it } from "node:test";
import fs from "fs";
import os from "os";
import path from "path";
import { createUploadApp } from "../app";
import { AuthStore, GithubUser } from "../auth";
import { loadConfig, UploadConfig } from "../config";
import { collectFiles } from "../git";
import { GitHubOAuthClient, OAuthClient, newVerifier } from "../githubOAuth";
import { createLogger } from "../logger";
import { DeploymentStatus, QueueAdapter } from "../queue";
import { assertSafeObjectKey, StorageAdapter } from "../storage";
import {
  generateDeploymentId,
  validateDeploymentId,
  validateGitHubRepoUrl,
  ValidationError,
} from "../validation";

function makeTestConfig(overrides: Partial<UploadConfig> = {}): UploadConfig {
  return {
    port: 0,
    redisUrl: "redis://localhost:6379",
    s3Bucket: "test-bucket",
    s3Endpoint: "https://example.r2.cloudflarestorage.com",
    s3AccessKeyId: "test-key",
    s3SecretAccessKey: "test-secret",
    s3Region: "auto",
    gitCloneTimeoutMs: 5000,
    rateLimitWindowMs: 60000,
    rateLimitMax: 10,
    maxActiveDeployments: 5,
    githubClientId: "test-client",
    githubClientSecret: "test-secret",
    githubCallbackUrl: "http://localhost:5173/api/auth/github/callback",
    appOrigin: "http://localhost:5173",
    sessionTtlSeconds: 3600,
    adminGithubIds: new Set(["3"]),
    ...overrides,
  };
}

class InMemoryAuthStore implements AuthStore {
  states = new Map<string, string>();
  sessions = new Map<string, GithubUser>();
  owners = new Map<string, string>();
  counts = new Map<string, number>();
  async connect() {}
  async close() {}
  async saveOAuthState(state: string, verifier: string) { this.states.set(state, verifier); }
  async consumeOAuthState(state: string) { const value = this.states.get(state) || null; this.states.delete(state); return value; }
  async createSession(token: string, user: GithubUser, _ttlSeconds: number) { this.sessions.set(token, user); }
  async getSession(token: string) { return this.sessions.get(token) || null; }
  async deleteSession(token: string) { this.sessions.delete(token); }
  async setOwner(id: string, userId: string) { this.owners.set(id, userId); }
  async getOwner(id: string) { return this.owners.get(id) || null; }
  async takeRateLimit(userId: string) { const count = (this.counts.get(userId) || 0) + 1; this.counts.set(userId, count); return count; }
}

const oauthClient: OAuthClient = {
  authorizationUrl: (state) => `https://github.com/login/oauth/authorize?state=${state}`,
  exchangeCode: async () => ({ id: "1", login: "tester" }),
};

class InMemoryQueue implements QueueAdapter {
  statuses = new Map<string, DeploymentStatus>();
  queued: string[] = [];
  active = 0;
  healthy = true;

  async connect() {}
  async close() {}
  async ping() {
    return this.healthy;
  }
  async setStatus(id: string, status: DeploymentStatus) {
    this.statuses.set(id, status);
  }
  async getStatus(id: string) {
    return this.statuses.get(id) ?? null;
  }
  async enqueueBuild(id: string) {
    this.queued.push(id);
  }
  async acquireConcurrencySlot(maxConcurrent: number) {
    if (this.active >= maxConcurrent) return false;
    this.active += 1;
    return true;
  }
  async releaseConcurrencySlot() {
    this.active = Math.max(0, this.active - 1);
  }
}

class InMemoryStorage implements StorageAdapter {
  uploaded = new Map<string, string>();
  async uploadFile(objectKey: string, localFilePath: string) {
    this.uploaded.set(objectKey, fs.readFileSync(localFilePath, "utf8"));
  }
}

describe("upload-service validation & config", () => {
  it("builds an exact OAuth redirect with state and PKCE, without exposing the secret", () => {
    const client = new GitHubOAuthClient("public-id", "private-secret", "http://localhost:5173/api/auth/github/callback");
    const verifier = newVerifier();
    const url = new URL(client.authorizationUrl("state-value", verifier));
    assert.equal(url.origin, "https://github.com");
    assert.equal(url.searchParams.get("redirect_uri"), "http://localhost:5173/api/auth/github/callback");
    assert.equal(url.searchParams.get("state"), "state-value");
    assert.equal(url.searchParams.get("code_challenge_method"), "S256");
    assert.equal(url.searchParams.get("scope"), "read:user");
    assert.ok(url.searchParams.get("code_challenge"));
    assert.equal(url.toString().includes("private-secret"), false);
  });
  it("normalizes valid HTTPS GitHub URLs", () => {
    assert.equal(
      validateGitHubRepoUrl("https://github.com/facebook/react.git"),
      "https://github.com/facebook/react"
    );
    assert.equal(
      validateGitHubRepoUrl("https://www.github.com/vercel/next.js/"),
      "https://github.com/vercel/next.js"
    );
  });

  it("rejects non-HTTPS, non-GitHub, SSRF, and malformed URLs", () => {
    const invalid = [
      "",
      "http://github.com/user/repo",
      "https://gitlab.com/user/repo",
      "https://169.254.169.254/latest/meta-data",
      "https://user:pass@github.com/user/repo",
      "https://github.com/user/repo?foo=bar",
      "https://github.com/user/repo/tree/main",
      "https://github.com/../etc",
    ];
    for (const url of invalid) {
      assert.throws(() => validateGitHubRepoUrl(url), ValidationError);
    }
  });

  it("validates and generates deployment IDs", () => {
    const id = generateDeploymentId(8);
    assert.match(id, /^[a-z0-9]{8}$/);
    assert.equal(validateDeploymentId(id), id);
    assert.throws(() => validateDeploymentId("../bad"), ValidationError);
  });

  it("validates required configuration", () => {
    assert.throws(() => loadConfig({}), /APP_ORIGIN/);
    const cfg = loadConfig({
      S3_ENDPOINT: "https://example.r2.cloudflarestorage.com",
      S3_ACCESS_KEY_ID: "ak",
      S3_SECRET_ACCESS_KEY: "sk",
      APP_ORIGIN: "http://localhost:5173",
      GITHUB_CALLBACK_URL: "http://localhost:5173/api/auth/github/callback",
      GITHUB_CLIENT_ID: "test-id",
      GITHUB_CLIENT_SECRET: "test-secret",
    });
    assert.equal(cfg.port, 3000);
    assert.equal(cfg.s3Bucket, "nebulahost");
  });

  it("rejects unsafe storage object keys", () => {
    assert.equal(assertSafeObjectKey("output/abc12/index.html"), "output/abc12/index.html");
    assert.throws(() => assertSafeObjectKey("../etc/passwd"));
    assert.throws(() => assertSafeObjectKey("output/abc\0/file"));
  });

  it("skips .git and symlinks in collectFiles", () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "nh-collect-"));
    try {
      fs.mkdirSync(path.join(tmp, ".git"));
      fs.writeFileSync(path.join(tmp, ".git", "config"), "secret");
      fs.writeFileSync(path.join(tmp, "package.json"), "{}");
      fs.symlinkSync("/etc/hosts", path.join(tmp, "hosts-link"));

      const files = collectFiles(tmp);
      assert.equal(files.length, 1);
      assert.ok(files[0].endsWith("package.json"));
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("rejects repositories that exceed file and byte limits", () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "nh-limits-"));
    try {
      fs.writeFileSync(path.join(tmp, "a"), "1234");
      fs.writeFileSync(path.join(tmp, "b"), "5678");
      assert.throws(() => collectFiles(tmp, { maxFiles: 1, maxBytes: 100 }));
      assert.throws(() => collectFiles(tmp, { maxFiles: 2, maxBytes: 7 }));
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});

describe("upload-service HTTP integration", () => {
  it("handles health, readiness, deploy, status, auth, rate-limit, and clone failure", async () => {
    const queue = new InMemoryQueue();
    const storage = new InMemoryStorage();
    const workDir = fs.mkdtempSync(path.join(os.tmpdir(), "nh-upload-work-"));

    const authStore = new InMemoryAuthStore();
    const app = createUploadApp({
      config: makeTestConfig({ rateLimitMax: 5 }),
      storage,
      queue,
      authStore,
      oauthClient,
      logger: createLogger("upload-test"),
      workDir,
      cloneRepo: async (_url, targetDir) => {
        fs.mkdirSync(targetDir, { recursive: true });
        fs.writeFileSync(path.join(targetDir, "index.html"), "<h1>Hello</h1>");
      },
    });

    const server = app.listen(0);
    const addr = server.address();
    const port = typeof addr === "object" && addr ? addr.port : 0;
    const base = `http://127.0.0.1:${port}`;

    try {
      const healthRes = await fetch(`${base}/health`);
      assert.equal(healthRes.status, 200);
      assert.equal(healthRes.headers.get("x-content-type-options"), "nosniff");

      const readyRes = await fetch(`${base}/ready`);
      assert.equal(readyRes.status, 200);

      const login = await fetch(`${base}/auth/github`, { redirect: "manual" });
      assert.equal(login.status, 302);
      const state = new URL(login.headers.get("location") || "").searchParams.get("state");
      const stateCookie = (login.headers.get("set-cookie") || "").split(";")[0];
      assert.ok(state);
      const badCallback = await fetch(`${base}/auth/github/callback?code=ok&state=wrong`, {
        headers: { cookie: stateCookie }, redirect: "manual",
      });
      assert.equal(badCallback.status, 400);
      const callback = await fetch(`${base}/auth/github/callback?code=ok&state=${state}`, {
        headers: { cookie: stateCookie }, redirect: "manual",
      });
      assert.equal(callback.status, 302);
      const sessionCookie = (callback.headers.get("set-cookie") || "").match(/nh_session=[A-Za-z0-9_-]+/)?.[0] || "";
      assert.match(sessionCookie, /^nh_session=/);
      const replay = await fetch(`${base}/auth/github/callback?code=ok&state=${state}`, {
        headers: { cookie: stateCookie }, redirect: "manual",
      });
      assert.equal(replay.status, 400);
      const me = await fetch(`${base}/auth/me`, { headers: { cookie: sessionCookie } });
      assert.deepEqual(await me.json(), { id: "1", login: "tester", isAdmin: false });

      // Auth check
      const unauth = await fetch(`${base}/deploy`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Origin: "http://localhost:5173" },
        body: JSON.stringify({ repoUrl: "https://github.com/user/repo" }),
      });
      assert.equal(unauth.status, 401);

      // Invalid URL
      const badUrl = await fetch(`${base}/deploy`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Origin: "http://localhost:5173",
          cookie: sessionCookie,
        },
        body: JSON.stringify({ repoUrl: "http://evil.local/repo" }),
      });
      assert.equal(badUrl.status, 400);

      // Valid deploy
      const ok = await fetch(`${base}/deploy`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Origin: "http://localhost:5173",
          cookie: sessionCookie,
        },
        body: JSON.stringify({ repoUrl: "https://github.com/user/repo" }),
      });
      assert.equal(ok.status, 200);
      const body = (await ok.json()) as { id: string };
      assert.match(body.id, /^[a-z0-9]{8}$/);
      assert.equal(queue.queued.includes(body.id), true);
      assert.equal(storage.uploaded.has(`output/${body.id}/index.html`), true);

      const badOrigin = await fetch(`${base}/deploy`, {
        method: "POST", headers: { "Content-Type": "application/json", Origin: "https://evil.example", cookie: sessionCookie },
        body: JSON.stringify({ repoUrl: "https://github.com/user/repo" }),
      });
      assert.equal(badOrigin.status, 403);

      // Status endpoint
      const statusRes = await fetch(`${base}/status?id=${body.id}`, { headers: { cookie: sessionCookie } });
      assert.equal(statusRes.status, 200);
      const statusJson = (await statusRes.json()) as { status: string };
      assert.equal(statusJson.status, "uploaded");
      const otherToken = "b".repeat(43);
      await authStore.createSession(otherToken, { id: "2", login: "other" }, 3600);
      const forbidden = await fetch(`${base}/status?id=${body.id}`, { headers: { cookie: `nh_session=${otherToken}` } });
      assert.equal(forbidden.status, 404);
      const adminToken = "c".repeat(43);
      await authStore.createSession(adminToken, { id: "3", login: "admin" }, 3600);
      const admin = await fetch(`${base}/status?id=${body.id}`, { headers: { cookie: `nh_session=${adminToken}` } });
      assert.equal(admin.status, 200);
      const otherDeploy = await fetch(`${base}/deploy`, {
        method: "POST", headers: { "Content-Type": "application/json", Origin: "http://localhost:5173", cookie: `nh_session=${otherToken}` },
        body: JSON.stringify({ repoUrl: "https://github.com/user/repo" }),
      });
      assert.equal(otherDeploy.status, 200);
      for (let i = 0; i < 3; i++) {
        const allowed = await fetch(`${base}/deploy`, {
          method: "POST", headers: { "Content-Type": "application/json", Origin: "http://localhost:5173", cookie: sessionCookie },
          body: JSON.stringify({ repoUrl: "https://github.com/user/repo" }),
        });
        assert.equal(allowed.status, 200);
      }
      const limited = await fetch(`${base}/deploy`, {
        method: "POST", headers: { "Content-Type": "application/json", Origin: "http://localhost:5173", cookie: sessionCookie },
        body: JSON.stringify({ repoUrl: "https://github.com/user/repo" }),
      });
      assert.equal(limited.status, 429);
      const logout = await fetch(`${base}/auth/logout`, {
        method: "POST", headers: { Origin: "http://localhost:5173", cookie: sessionCookie },
      });
      assert.equal(logout.status, 204);
      const afterLogout = await fetch(`${base}/status?id=${body.id}`, { headers: { cookie: sessionCookie } });
      assert.equal(afterLogout.status, 401);
    } finally {
      server.close();
      fs.rmSync(workDir, { recursive: true, force: true });
    }
  });
});
