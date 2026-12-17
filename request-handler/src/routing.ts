import path from "path";

const DEPLOYMENT_ID_REGEX = /^[a-z0-9]{5,12}$/;

function normalizeHost(hostname: string): string {
  return hostname.toLowerCase().split(":")[0].replace(/\.$/, "");
}

export function extractDeploymentId(hostname: string): string | null {
  if (!hostname) return null;
  const cleanHost = normalizeHost(hostname);
  if (cleanHost === "localhost" || cleanHost === "127.0.0.1") {
    return null;
  }

  // Only serve deployment subdomains under the configured namespace.
  // Default supports local dev and the production NebulaHost namespace.
  const suffix = (process.env.HOSTED_DOMAIN_SUFFIX || ".nebula.prashantdev.site").toLowerCase();
  const isLocal = cleanHost.endsWith(".localhost");
  const isHosted = suffix && cleanHost.endsWith(suffix);
  if (!isLocal && !isHosted) {
    return null;
  }

  const subdomain = cleanHost.split(".")[0];
  if (!subdomain || !DEPLOYMENT_ID_REGEX.test(subdomain)) {
    return null;
  }
  return subdomain;
}

export function sanitizeRequestPath(rawPath: string): string | null {
  if (!rawPath || rawPath.includes("\0")) {
    return null;
  }

  let decoded: string;
  try {
    decoded = decodeURIComponent(rawPath);
  } catch {
    return null;
  }

  if (decoded.includes("\\") || decoded.includes("..")) {
    return null;
  }

  const normalized = path.posix.normalize(decoded);
  if (normalized.includes("..")) {
    return null;
  }

  return normalized === "/" ? "/index.html" : normalized.startsWith("/") ? normalized : `/${normalized}`;
}
