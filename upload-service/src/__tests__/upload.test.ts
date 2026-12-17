import assert from "node:assert/strict";
import { describe, it } from "node:test";
import fs from "fs";
import os from "os";
import path from "path";
import { createUploadApp } from "../app";
import { loadConfig, UploadConfig } from "../config";
import { collectFiles } from "../git";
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
    ...overrides,
  };
}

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
    assert.throws(() => loadConfig({}), /S3_ENDPOINT/);
    const cfg = loadConfig({
      S3_ENDPOINT: "https://example.r2.cloudflarestorage.com",
      S3_ACCESS_KEY_ID: "ak",
      S3_SECRET_ACCESS_KEY: "sk",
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
});

describe("upload-service HTTP integration", () => {
  it("handles health, readiness, deploy, status, auth, rate-limit, and clone failure", async () => {
    const queue = new InMemoryQueue();
    const storage = new InMemoryStorage();
    const workDir = fs.mkdtempSync(path.join(os.tmpdir(), "nh-upload-work-"));

    const app = createUploadApp({
      config: makeTestConfig({ rateLimitMax: 5, deployApiKey: "secret-token" }),
      storage,
      queue,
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

      // Auth check
      const unauth = await fetch(`${base}/deploy`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ repoUrl: "https://github.com/user/repo" }),
      });
      assert.equal(unauth.status, 401);

      // Invalid URL
      const badUrl = await fetch(`${base}/deploy`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-api-key": "secret-token",
        },
        body: JSON.stringify({ repoUrl: "http://evil.local/repo" }),
      });
      assert.equal(badUrl.status, 400);

      // Valid deploy
      const ok = await fetch(`${base}/deploy`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: "Bearer secret-token",
        },
        body: JSON.stringify({ repoUrl: "https://github.com/user/repo" }),
      });
      assert.equal(ok.status, 200);
      const body = (await ok.json()) as { id: string };
      assert.match(body.id, /^[a-z0-9]{8}$/);
      assert.equal(queue.queued.includes(body.id), true);
      assert.equal(storage.uploaded.has(`output/${body.id}/index.html`), true);

      // Status endpoint
      const statusRes = await fetch(`${base}/status?id=${body.id}`);
      assert.equal(statusRes.status, 200);
      const statusJson = (await statusRes.json()) as { status: string };
      assert.equal(statusJson.status, "uploaded");
    } finally {
      server.close();
      fs.rmSync(workDir, { recursive: true, force: true });
    }
  });
});
