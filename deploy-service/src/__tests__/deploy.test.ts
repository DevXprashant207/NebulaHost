import assert from "node:assert/strict";
import { describe, it } from "node:test";
import fs from "fs";
import os from "os";
import path from "path";
import { createSanitizedBuildEnv } from "../builder";
import { loadConfig } from "../config";
import { createLogger } from "../logger";
import {
  DeployStorageAdapter,
  resolveBuildOutputDir,
  resolveSafeSubpath,
  validateBuiltArtifacts,
} from "../storage";
import { DeploymentStatus, processDeployment, withRetry } from "../worker";

describe("deploy-service unit tests", () => {
  it("validates configuration and rejects missing secrets", () => {
    assert.throws(() => loadConfig({}), /S3_ENDPOINT/);
    const cfg = loadConfig({
      S3_ENDPOINT: "https://example.r2.cloudflarestorage.com",
      S3_ACCESS_KEY_ID: "ak",
      S3_SECRET_ACCESS_KEY: "sk",
    });
    assert.equal(cfg.buildTimeoutMs, 300000);
    assert.equal(cfg.buildTrustedCacheDir, "/opt/nebulahost-cache/portfolio");
    assert.equal(cfg.dockerIsolatedBuild, true);
  });

  it("blocks path traversal in resolveSafeSubpath", () => {
    const base = "/tmp/nebulahost-test";
    assert.equal(
      resolveSafeSubpath(base, "src/App.tsx"),
      path.resolve(base, "src/App.tsx")
    );
    assert.throws(() => resolveSafeSubpath(base, "../../etc/passwd"));
    assert.throws(() => resolveSafeSubpath(base, "src/\0bad"));
  });

  it("resolves dist/ or build/ output directories and requires index.html", () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "nh-out-"));
    try {
      assert.throws(() => resolveBuildOutputDir(tmp));
      const buildDir = path.join(tmp, "build");
      fs.mkdirSync(buildDir);
      assert.equal(resolveBuildOutputDir(tmp), buildDir);
      assert.throws(() => validateBuiltArtifacts(buildDir), /index\.html/);
      fs.writeFileSync(path.join(buildDir, "index.html"), "<html></html>");
      const files = validateBuiltArtifacts(buildDir);
      assert.equal(files.length, 1);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("strips host secrets from sanitized build env", () => {
    const env = createSanitizedBuildEnv({
      PATH: "/usr/bin",
      S3_SECRET_ACCESS_KEY: "super-secret",
      REDIS_URL: "redis://internal:6379",
    });
    assert.equal(env.S3_SECRET_ACCESS_KEY, undefined);
    assert.equal(env.REDIS_URL, undefined);
    assert.equal(env.NODE_ENV, "production");
  });

  it("retries transient failures in withRetry", async () => {
    let attempts = 0;
    const result = await withRetry(async () => {
      attempts++;
      if (attempts < 2) throw new Error("transient");
      return "ok";
    }, 2);
    assert.equal(result, "ok");
    assert.equal(attempts, 2);
  });
});

describe("deploy-service worker orchestration", () => {
  it("transitions building -> deployed and cleans up workspace", async () => {
    const workDir = fs.mkdtempSync(path.join(os.tmpdir(), "nh-worker-"));
    const transitions: DeploymentStatus[] = [];

    const storage: DeployStorageAdapter = {
      downloadPrefix: async (_prefix, targetDir) => {
        fs.mkdirSync(targetDir, { recursive: true });
        fs.writeFileSync(path.join(targetDir, "package.json"), "{}");
        return 1;
      },
      uploadDirectory: async () => 2,
    };

    try {
      await processDeployment("abc12345", {
        storage,
        builder: {
          build: async (projectDir) => {
            const dist = path.join(projectDir, "dist");
            fs.mkdirSync(dist, { recursive: true });
            fs.writeFileSync(path.join(dist, "index.html"), "<h1>OK</h1>");
          },
        },
        statusStore: {
          setStatus: async (_id, status) => {
            transitions.push(status);
          },
        },
        logger: createLogger("deploy-test"),
        workDir,
        buildTimeoutMs: 5000,
        maxRetries: 1,
      });

      assert.deepEqual(transitions, ["building", "deployed"]);
      assert.equal(fs.existsSync(path.join(workDir, "abc12345")), false);
    } finally {
      fs.rmSync(workDir, { recursive: true, force: true });
    }
  });

  it("marks deployment failed on build error and cleans up workspace", async () => {
    const workDir = fs.mkdtempSync(path.join(os.tmpdir(), "nh-worker-fail-"));
    const transitions: DeploymentStatus[] = [];

    const storage: DeployStorageAdapter = {
      downloadPrefix: async (_prefix, targetDir) => {
        fs.mkdirSync(targetDir, { recursive: true });
        return 1;
      },
      uploadDirectory: async () => 0,
    };

    try {
      await assert.rejects(
        () =>
          processDeployment("fail1234", {
            storage,
            builder: {
              build: async () => {
                throw new Error("npm run build exited with code 1");
              },
            },
            statusStore: {
              setStatus: async (_id, status) => {
                transitions.push(status);
              },
            },
            logger: createLogger("deploy-test"),
            workDir,
            buildTimeoutMs: 5000,
            maxRetries: 0,
          }),
        /exited with code 1/
      );

      assert.deepEqual(transitions, ["building", "failed"]);
      assert.equal(fs.existsSync(path.join(workDir, "fail1234")), false);
    } finally {
      fs.rmSync(workDir, { recursive: true, force: true });
    }
  });
});
