import crypto from "crypto";

export class ValidationError extends Error {
  readonly statusCode = 400;

  constructor(message: string) {
    super(message);
    this.name = "ValidationError";
  }
}

const GITHUB_SEGMENT_REGEX = /^[A-Za-z0-9._-]+$/;
const DEPLOYMENT_ID_REGEX = /^[a-z0-9]{5,12}$/;
const ID_ALPHABET = "123456789abcdefghijklmnopqrstuvwxyz";

/**
 * Validates and normalizes a public GitHub repository URL.
 * Rejects non-HTTPS protocols, embedded credentials, query strings, fragments, and non-GitHub hosts.
 */
export function validateGitHubRepoUrl(rawUrl: unknown): string {
  if (typeof rawUrl !== "string" || !rawUrl.trim()) {
    throw new ValidationError(
      "Please provide a valid public GitHub repository URL (e.g. https://github.com/username/repo)."
    );
  }

  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    throw new ValidationError(
      "Please provide a valid public GitHub repository URL (e.g. https://github.com/username/repo)."
    );
  }

  if (parsed.protocol !== "https:") {
    throw new ValidationError("Only HTTPS GitHub repository URLs are supported.");
  }

  if (parsed.username || parsed.password) {
    throw new ValidationError("Repository URL must not contain embedded credentials.");
  }

  const host = parsed.hostname.toLowerCase();
  if (host !== "github.com" && host !== "www.github.com") {
    throw new ValidationError("Only github.com repositories are supported.");
  }

  if (parsed.port || parsed.search || parsed.hash) {
    throw new ValidationError("Repository URL must not include ports, query parameters, or fragments.");
  }

  const segments = parsed.pathname.split("/").filter(Boolean);
  if (segments.length !== 2) {
    throw new ValidationError(
      "Repository URL must point to a repository root (https://github.com/owner/repo)."
    );
  }

  const [owner, rawRepo] = segments;
  const repo = rawRepo.replace(/\.git$/i, "");

  if (
    !owner ||
    !repo ||
    owner === "." ||
    owner === ".." ||
    repo === "." ||
    repo === ".." ||
    !GITHUB_SEGMENT_REGEX.test(owner) ||
    !GITHUB_SEGMENT_REGEX.test(repo)
  ) {
    throw new ValidationError("Repository owner or name contains invalid characters.");
  }

  return `https://github.com/${owner}/${repo}`;
}

export function validateDeploymentId(rawId: unknown): string {
  if (typeof rawId !== "string" || !DEPLOYMENT_ID_REGEX.test(rawId)) {
    throw new ValidationError("Invalid deployment id.");
  }
  return rawId;
}

export function generateDeploymentId(length = 8): string {
  const bytes = crypto.randomBytes(length);
  let id = "";
  for (let i = 0; i < length; i++) {
    id += ID_ALPHABET[bytes[i] % ID_ALPHABET.length];
  }
  return id;
}
