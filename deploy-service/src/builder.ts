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
    const timer = setTimeout(() => {
      if (!settled) {
        settled = true;
        child.kill("SIGKILL");
        reject(new Error(`Build timed out after ${timeoutMs}ms`));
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
          reject(new Error(`${command} ${args.join(" ")} exited with code ${code}`));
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
  constructor(private readonly image: string) {}

  async build(projectDir: string, timeoutMs: number): Promise<void> {
    const args = [
      "run",
      "--rm",
      "--network=none",
      "--cap-drop=ALL",
      "--security-opt=no-new-privileges",
      "--user",
      "1000:1000",
      "--cpus=1",
      "--memory=1024m",
      "--pids-limit=128",
      "-v",
      `${projectDir}:/workspace:rw`,
      "-w",
      "/workspace",
      this.image,
      "sh",
      "-c",
      "npm install --no-audit --no-fund && npm run build",
    ];
    await runCommand("docker", args, projectDir, timeoutMs, {
      PATH: process.env.PATH || "/usr/local/bin:/usr/bin:/bin",
    });
  }
}
