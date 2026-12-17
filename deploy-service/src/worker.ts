import { execFileSync } from "child_process";
import fs from "fs";
import path from "path";
import { BuildRunner } from "./builder";
import { Logger } from "./logger";
import { DeployStorageAdapter, resolveBuildOutputDir } from "./storage";

export type DeploymentStatus = "uploading" | "uploaded" | "building" | "deployed" | "failed";

export interface StatusStore {
  setStatus(id: string, status: DeploymentStatus): Promise<void>;
}

export interface WorkerDeps {
  storage: DeployStorageAdapter;
  builder: BuildRunner;
  statusStore: StatusStore;
  logger: Logger;
  workDir: string;
  buildTimeoutMs: number;
  maxRetries: number;
}

export async function withRetry<T>(fn: () => Promise<T>, maxRetries: number): Promise<T> {
  let lastError: unknown;
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    try {
      return await fn();
    } catch (err) {
      lastError = err;
    }
  }
  throw lastError;
}

function logWarn(logger: Logger, message: string, meta?: Record<string, unknown>): void {
  if (typeof (logger as any).warn === "function") (logger as any).warn(message, meta);
  else logger.info(message, meta);
}

function ensureWorkspaceOwnership(projectDir: string, logger: Logger, deploymentId: string): void {
  // Production builds run as uid 1000 inside a read-only container; the host must make
  // the unpacked source writable by that uid. Best-effort: if not permitted (e.g. local dev),
  // log and continue so non-root/owned workspaces still work.
  try {
    execFileSync("chown", ["-hR", "1000:1000", "--", projectDir], { stdio: ["ignore", "ignore", "pipe"] });
  } catch (err) {
    logWarn(logger, "Could not chown workspace to build uid; continuing", {
      deploymentId,
      error: err instanceof Error ? err.message : "Unknown error",
    });
  }
}

async function withTimeout<T>(promise: Promise<T>, timeoutMs: number, label: string): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<T>((_, reject) => {
        timer = setTimeout(() => reject(new Error(`${label} timed out after ${timeoutMs}ms`)), timeoutMs);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export async function processDeployment(id: string, deps: WorkerDeps): Promise<void> {
  if (!/^[a-z0-9]{5,12}$/.test(id)) {
    throw new Error("Invalid deployment id in build queue");
  }
  const projectDir = path.join(deps.workDir, id);
  const startedAt = Date.now();
  const stageTimeoutMs = Math.max(deps.buildTimeoutMs + 60_000, 120_000);

  try {
    fs.rmSync(projectDir, { recursive: true, force: true });
    fs.mkdirSync(deps.workDir, { recursive: true });
    deps.logger.info("Deployment claimed", { deploymentId: id, projectDir });
    await deps.statusStore.setStatus(id, "building");
    deps.logger.info("Status set to building", { deploymentId: id });

    deps.logger.info("Downloading source from storage", { deploymentId: id, prefix: `output/${id}` });
    const downloaded = await withTimeout(
      withRetry(() => deps.storage.downloadPrefix(`output/${id}`, projectDir), deps.maxRetries),
      stageTimeoutMs,
      "Source download"
    );
    deps.logger.info("Source download complete", { deploymentId: id, fileCount: downloaded });
    if (downloaded === 0) {
      throw new Error(`No source files found in storage for deployment ${id}`);
    }

    ensureWorkspaceOwnership(projectDir, deps.logger, id);
    deps.logger.info("Starting isolated Docker build", {
      deploymentId: id,
      timeoutMs: deps.buildTimeoutMs,
    });
    await deps.builder.build(projectDir, deps.buildTimeoutMs);
    deps.logger.info("Docker build finished", { deploymentId: id, durationMs: Date.now() - startedAt });

    const buildOutputDir = resolveBuildOutputDir(projectDir);
    deps.logger.info("Uploading build artifacts", { deploymentId: id, buildOutputDir });
    const uploadedCount = await withTimeout(
      withRetry(() => deps.storage.uploadDirectory(buildOutputDir, `dist/${id}`), deps.maxRetries),
      stageTimeoutMs,
      "Artifact upload"
    );

    await deps.statusStore.setStatus(id, "deployed");
    deps.logger.info("Deployment build succeeded", {
      deploymentId: id,
      artifactCount: uploadedCount,
      durationMs: Date.now() - startedAt,
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : "Unknown build error";
    deps.logger.error("Deployment build failed", {
      deploymentId: id,
      error: message,
      durationMs: Date.now() - startedAt,
    });
    try {
      await deps.statusStore.setStatus(id, "failed");
    } catch (statusErr) {
      deps.logger.error("Failed to mark deployment as failed", {
        deploymentId: id,
        error: statusErr instanceof Error ? statusErr.message : "Unknown error",
      });
    }
    throw err;
  } finally {
    try {
      fs.rmSync(projectDir, { recursive: true, force: true });
    } catch (cleanupErr) {
      logWarn(deps.logger, "Failed to clean workspace", {
        deploymentId: id,
        error: cleanupErr instanceof Error ? cleanupErr.message : "Unknown error",
      });
    }
  }
}
