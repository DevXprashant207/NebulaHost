import { spawn } from "child_process";

export interface BuildRunner {
  build(projectDir: string, timeoutMs: number): Promise<void>;
}

/**
 * Creates a sanitized environment for untrusted builds so host secrets (R2, Redis, API keys)
 * are never exposed to third-party npm install/build scripts.
 */
export function createSanitizedBuildEnv(baseEnv: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  return {
    PATH: baseEnv.PATH || "/usr/local/bin:/usr/bin:/bin",
    HOME: baseEnv.HOME || "/tmp",
    NODE_ENV: "production",
    CI: "true",
    npm_config_audit: "false",
    npm_config_fund: "false",
  };
}

function truncateTail(input: string, maxChars: number): string {
  if (input.length <= maxChars) return input;
  return input.slice(-maxChars);
}

function runCommand(
  command: string,
  args: string[],
  cwd: string,
  timeoutMs: number,
  env: NodeJS.ProcessEnv
): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      cwd,
      shell: false,
      env,
      stdio: ["ignore", "pipe", "pipe"],
    });

    let settled = false;
    let stdout = "";
    let stderr = "";
    const capture = (chunk: Buffer, target: "stdout" | "stderr") => {
      const text = chunk.toString("utf8");
      if (target === "stdout") stdout = truncateTail(stdout + text, 8000);
      else stderr = truncateTail(stderr + text, 8000);
    };
    child.stdout?.on("data", (chunk: Buffer) => capture(chunk, "stdout"));
    child.stderr?.on("data", (chunk: Buffer) => capture(chunk, "stderr"));

    const timer = setTimeout(() => {
      if (!settled) {
        settled = true;
        child.kill("SIGKILL");
        const detail = truncateTail((stderr || stdout).trim(), 500);
        reject(new Error(`Build timed out after ${timeoutMs}ms${detail ? `: ${detail}` : ""}`));
      }
    }, timeoutMs);

    child.on("error", (err) => {
      if (!settled) {
        settled = true;
        clearTimeout(timer);
        reject(err);
      }
    });

    child.on("close", (code) => {
      if (!settled) {
        settled = true;
        clearTimeout(timer);
        if (code === 0) {
          resolve();
        } else {
          const detail = truncateTail((stderr || stdout).trim(), 500);
          reject(new Error(`${command} ${args.join(" ")} exited with code ${code}${detail ? `: ${detail}` : ""}`));
        }
      }
    });
  });
}

export class LocalBuildRunner implements BuildRunner {
  async build(projectDir: string, timeoutMs: number): Promise<void> {
    const sanitizedEnv = createSanitizedBuildEnv();
    await runCommand("npm", ["install", "--no-audit", "--no-fund"], projectDir, timeoutMs, sanitizedEnv);
    await runCommand("npm", ["run", "build"], projectDir, timeoutMs, sanitizedEnv);
  }
}

export class DockerBuildRunner implements BuildRunner {
  constructor(
    private readonly image: string,
    private readonly trustedCacheDir = "/opt/nebulahost-cache/portfolio"
  ) {}

  async build(projectDir: string, timeoutMs: number): Promise<void> {
    const args = [
      "run",
      "--rm",
      "--pull=never",
      "--init",
      "--network=none",
      "--read-only",
      "-e",
      "npm_config_cache=/tmp/npm-cache",
      "--tmpfs=/tmp:rw,noexec,nosuid,size=128m",
      "--cap-drop=ALL",
      "--security-opt=no-new-privileges",
      "--user",
      "1000:1000",
      "--cpus=1",
      "--memory=512m",
      "--memory-swap=1024m",
      "--pids-limit=256",
      "-v",
      `${projectDir}:/workspace:rw`,
      "-v",
      `${this.trustedCacheDir}:/trusted-cache:ro`,
      "-e",
      "HOME=/tmp",
      "-w",
      "/workspace",
      this.image,
      "sh",
      "-c",
      "mkdir -p /tmp/npm-cache && cp -R /trusted-cache/. /tmp/npm-cache/ && npm ci --offline --ignore-scripts --no-audit --no-fund && npm run build",
    ];
    await runCommand("docker", args, projectDir, timeoutMs, {
      PATH: process.env.PATH || "/usr/local/bin:/usr/bin:/bin",
    });
  }
}
