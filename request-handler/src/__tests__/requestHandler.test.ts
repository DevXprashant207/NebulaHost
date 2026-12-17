import assert from "node:assert/strict";
import { describe, it } from "node:test";
import http from "node:http";
import { createRequestHandlerApp } from "../app";
import { loadConfig } from "../config";
import { createLogger } from "../logger";
import { getContentType } from "../mime";
import { extractDeploymentId, sanitizeRequestPath } from "../routing";
import { AssetNotFoundError, AssetStorageAdapter } from "../storage";

function requestWithHost(port: number, pathname: string, host: string): Promise<{ status: number; body: string; headers: http.IncomingHttpHeaders }> {
  return new Promise((resolve, reject) => {
    http.get({ hostname: "127.0.0.1", port, path: pathname, headers: { Host: host } }, (response) => {
      const chunks: Buffer[] = [];
      response.on("data", (chunk: Buffer) => chunks.push(chunk));
      response.on("end", () => resolve({ status: response.statusCode || 0, body: Buffer.concat(chunks).toString(), headers: response.headers }));
      response.on("error", reject);
    }).on("error", reject);
  });
}

describe("request-handler unit tests", () => {
  it("detects MIME types safely", () => {
    assert.equal(getContentType("/index.html"), "text/html; charset=utf-8");
    assert.equal(getContentType("/assets/app.css"), "text/css; charset=utf-8");
    assert.equal(getContentType("/assets/main.js"), "application/javascript; charset=utf-8");
    assert.equal(getContentType("/logo.svg"), "image/svg+xml");
    assert.equal(getContentType("/unknown.bin"), "application/octet-stream");
  });

  it("extracts valid deployment IDs and rejects invalid hostnames", () => {
    const prev = process.env.HOSTED_DOMAIN_SUFFIX;
    try {
      process.env.HOSTED_DOMAIN_SUFFIX = ".nebula.prashantdev.site";
      assert.equal(extractDeploymentId("v22gj.localhost"), "v22gj");
      assert.equal(extractDeploymentId("s98ohtos.nebula.prashantdev.site"), "s98ohtos");
      assert.equal(extractDeploymentId("abc12345.nebula.prashantdev.site:443"), "abc12345");
      assert.equal(extractDeploymentId("nebula.prashantdev.site"), null);
      assert.equal(extractDeploymentId("abc12345.prashantdev.site"), null);
      assert.equal(extractDeploymentId("localhost"), null);
      assert.equal(extractDeploymentId("127.0.0.1"), null);
      assert.equal(extractDeploymentId("ab.localhost"), null);
    } finally {
      if (prev === undefined) delete process.env.HOSTED_DOMAIN_SUFFIX;
      else process.env.HOSTED_DOMAIN_SUFFIX = prev;
    }
  });

  it("sanitizes request paths and blocks traversal", () => {
    assert.equal(sanitizeRequestPath("/"), "/index.html");
    assert.equal(sanitizeRequestPath("/assets/app.js"), "/assets/app.js");
    assert.equal(sanitizeRequestPath("/../../etc/passwd"), null);
    assert.equal(sanitizeRequestPath("/%2e%2e/secret"), null);
    assert.equal(sanitizeRequestPath("/bad\\path"), null);
  });

  it("validates configuration", () => {
    assert.throws(() => loadConfig({}), /S3_ENDPOINT/);
  });
});

describe("request-handler HTTP integration", () => {
  it("serves static assets, SPA fallback, 404, 400, and handles 401 storage errors", async () => {
    const assets = new Map<string, Buffer>([
      ["dist/abc12/index.html", Buffer.from("<html><body>App</body></html>")],
      ["dist/abc12/assets/app.js", Buffer.from("console.log('ok');")],
    ]);

    const storage: AssetStorageAdapter = {
      getObject: async (key: string) => {
        if (key.startsWith("dist/unauth1")) {
          const err: any = new Error("Unauthorized");
          err.$metadata = { httpStatusCode: 401 };
          throw err;
        }
        const found = assets.get(key);
        if (!found) throw new AssetNotFoundError(key);
        return found;
      },
    };

    const app = createRequestHandlerApp({
      storage,
      logger: createLogger("request-handler-test"),
    });

    const server = app.listen(0);
    const addr = server.address();
    const port = typeof addr === "object" && addr ? addr.port : 0;
    try {
      // Health check on root localhost
      const health = await requestWithHost(port, "/health", "localhost");
      assert.equal(health.status, 200);

      // Index page
      const indexRes = await requestWithHost(port, "/", "abc12.localhost");
      assert.equal(indexRes.status, 200);
      assert.equal(indexRes.headers["x-content-type-options"], "nosniff");
      assert.match(indexRes.body, /App/);

      // SPA fallback route
      const spaRes = await requestWithHost(port, "/settings/profile", "abc12.localhost");
      assert.equal(spaRes.status, 200);
      assert.match(spaRes.body, /App/);

      // Missing static asset with extension -> 404
      const missingRes = await requestWithHost(port, "/missing.png", "abc12.localhost");
      assert.equal(missingRes.status, 404);

      // Traversal -> 400
      const traversalRes = await requestWithHost(port, "/%2e%2e/secret", "abc12.localhost");
      assert.equal(traversalRes.status, 400);

      // Storage 401 -> 500 without crashing
      const unauthRes = await requestWithHost(port, "/", "unauth1.localhost");
      assert.equal(unauthRes.status, 500);
    } finally {
      server.close();
    }
  });
});
