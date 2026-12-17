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
      ["clone", "--depth", "1", "--single-branch", "--no-tags", "--", repoUrl, targetDir],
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
export function collectFiles(rootDir: string): string[] {
  const results: string[] = [];
  const entries = fs.readdirSync(rootDir);

  for (const entry of entries) {
    if (entry === ".git") continue;
    const fullPath = path.join(rootDir, entry);
    const stat = fs.lstatSync(fullPath);

    if (stat.isSymbolicLink()) {
      continue;
    }
    if (stat.isDirectory()) {
      results.push(...collectFiles(fullPath));
    } else if (stat.isFile()) {
      results.push(fullPath);
    }
  }

  return results;
}
