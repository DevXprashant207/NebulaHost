import { execFile } from "child_process";
import fs from "fs";
import path from "path";

export type RepoCloner = (repoUrl: string, targetDir: string, timeoutMs: number) => Promise<void>;

/**
 * Clones a repository without invoking a shell, disabling interactive prompts and non-HTTPS protocols.
 */
export function cloneRepository(
  repoUrl: string,
  targetDir: string,
  timeoutMs: number
): Promise<void> {
  return new Promise((resolve, reject) => {
    execFile(
      "git",
      ["-c", "http.followRedirects=false", "-c", "protocol.file.allow=never", "clone", "--depth", "1", "--single-branch", "--no-tags", "--", repoUrl, targetDir],
      {
        shell: false,
        timeout: timeoutMs,
        env: {
          PATH: process.env.PATH || "/usr/local/bin:/usr/bin:/bin",
          GIT_TERMINAL_PROMPT: "0",
          GIT_ALLOW_PROTOCOL: "https",
        },
      },
      (err) => {
        if (err) {
          reject(new Error(`Git clone failed: ${err.message}`));
          return;
        }
        resolve();
      }
    );
  });
}

/**
 * Recursively collects regular files under rootDir while skipping .git and symbolic links.
 */
export function collectFiles(rootDir: string, limits = { maxFiles: 2000, maxBytes: 100 * 1024 * 1024 }): string[] {
  const results: string[] = [];
  let totalBytes = 0;
  function visit(dir: string): void {
  const entries = fs.readdirSync(dir);

  for (const entry of entries) {
    if (entry === ".git") continue;
    const fullPath = path.join(dir, entry);
    const stat = fs.lstatSync(fullPath);

    if (stat.isSymbolicLink()) {
      continue;
    }
    if (stat.isDirectory()) {
      visit(fullPath);
    } else if (stat.isFile()) {
      totalBytes += stat.size;
      results.push(fullPath);
      if (results.length > limits.maxFiles || totalBytes > limits.maxBytes) {
        throw new Error("Repository exceeds upload file count or size limit");
      }
    }
  }
  }

  visit(rootDir);

  return results;
}
