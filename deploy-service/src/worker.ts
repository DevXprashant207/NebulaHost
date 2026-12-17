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

export async function processDeployment(id: string, deps: WorkerDeps): Promise<void> {
  const projectDir = path.join(deps.workDir, id);

  try {
    deps.logger.info("Starting deployment build", { deploymentId: id });
    await deps.statusStore.setStatus(id, "building");

    const downloaded = await withRetry(
      () => deps.storage.downloadPrefix(`output/${id}`, projectDir),
      deps.maxRetries
    );
    if (downloaded === 0) {
      throw new Error(`No source files found in storage for deployment ${id}`);
    }

    await deps.builder.build(projectDir, deps.buildTimeoutMs);

    const buildOutputDir = resolveBuildOutputDir(projectDir);
    const uploadedCount = await withRetry(
      () => deps.storage.uploadDirectory(buildOutputDir, `dist/${id}`),
      deps.maxRetries
    );

    await deps.statusStore.setStatus(id, "deployed");
    deps.logger.info("Deployment build succeeded", {
      deploymentId: id,
      artifactCount: uploadedCount,
    });
  } catch (err) {
    deps.logger.error("Deployment build failed", {
      deploymentId: id,
      error: err instanceof Error ? err.message : "Unknown build error",
    });
    await deps.statusStore.setStatus(id, "failed").catch(() => {});
    throw err;
  } finally {
    fs.rmSync(projectDir, { recursive: true, force: true });
  }
}
