const assert = require('node:assert/strict');
const { test } = require('node:test');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const { createUploadApp } = require('../upload-service/dist/app');
const { processDeployment } = require('../deploy-service/dist/worker');
const { createRequestHandlerApp } = require('../request-handler/dist/app');
const { AssetNotFoundError } = require('../request-handler/dist/storage');

function request(port, pathname, host) {
  return new Promise((resolve, reject) => {
    http.get({ hostname: '127.0.0.1', port, path: pathname, headers: { Host: host } }, response => {
      const chunks = [];
      response.on('data', chunk => chunks.push(chunk));
      response.on('end', () => resolve({ status: response.statusCode, body: Buffer.concat(chunks).toString() }));
      response.on('error', reject);
    }).on('error', reject);
  });
}

test('repository submission builds and serves a deployment', async () => {
  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nh-e2e-'));
  const objects = new Map();
  const statuses = new Map();
  const owners = new Map();
  const jobs = [];
  const logger = { info() {}, error() {} };
  const queue = {
    ping: async () => true,
    setStatus: async (id, status) => { statuses.set(id, status); },
    getStatus: async id => statuses.get(id) || null,
    enqueueBuild: async id => { jobs.push(id); },
    acquireConcurrencySlot: async () => true,
    releaseConcurrencySlot: async () => {},
  };
  const config = {
    port: 0, redisUrl: '', s3Bucket: '', s3Endpoint: '', s3AccessKeyId: '',
    s3SecretAccessKey: '', s3Region: '', gitCloneTimeoutMs: 1000,
    rateLimitWindowMs: 60000, rateLimitMax: 10, maxActiveDeployments: 1,
    githubClientId: 'test', githubClientSecret: 'test',
    githubCallbackUrl: 'http://localhost:5173/api/auth/github/callback',
    appOrigin: 'http://localhost:5173', sessionTtlSeconds: 3600,
    adminGithubIds: new Set(),
  };
  const sessionToken = 'a'.repeat(43);
  const authStore = {
    saveOAuthState: async () => {}, consumeOAuthState: async () => null,
    createSession: async () => {}, getSession: async token => token === sessionToken ? { id: '1', login: 'tester' } : null,
    deleteSession: async () => {},
    setOwner: async (id, userId) => { owners.set(id, userId); },
    getOwner: async id => owners.get(id) || null,
    takeRateLimit: async () => 1,
  };
  const upload = createUploadApp({
    config, queue, logger, workDir, authStore,
    oauthClient: { authorizationUrl: () => '', exchangeCode: async () => ({ id: '1', login: 'tester' }) },
    cloneRepo: async (_url, dir) => {
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path.join(dir, 'package.json'), '{"scripts":{"build":"echo ok"}}');
    },
    storage: { uploadFile: async (key, file) => { objects.set(key, fs.readFileSync(file)); } },
  });
  const uploadServer = upload.listen(0, '127.0.0.1');
  await new Promise(resolve => uploadServer.once('listening', resolve));
  const uploadPort = uploadServer.address().port;
  const handler = createRequestHandlerApp({
    logger,
    storage: { getObject: async key => {
      if (!objects.has(key)) throw new AssetNotFoundError(key);
      return objects.get(key);
    } },
  });
  const handlerServer = handler.listen(0, '127.0.0.1');
  await new Promise(resolve => handlerServer.once('listening', resolve));
  const handlerPort = handlerServer.address().port;
  try {
    const submitted = await fetch(`http://127.0.0.1:${uploadPort}/deploy`, {
      method: 'POST', headers: { 'content-type': 'application/json', origin: 'http://localhost:5173', cookie: `nh_session=${sessionToken}` },
      body: JSON.stringify({ repoUrl: 'https://github.com/example/example' }),
    });
    assert.equal(submitted.status, 200);
    const { id } = await submitted.json();
    assert.deepEqual(jobs, [id]);
    assert.equal(statuses.get(id), 'uploaded');
    await processDeployment(id, {
      logger, workDir, buildTimeoutMs: 1000, maxRetries: 0,
      statusStore: queue,
      storage: {
        downloadPrefix: async (prefix, dir) => {
          let count = 0;
          for (const [key, body] of objects) {
            if (!key.startsWith(`${prefix}/`)) continue;
            const target = path.join(dir, key.slice(prefix.length + 1));
            fs.mkdirSync(path.dirname(target), { recursive: true });
            fs.writeFileSync(target, body);
            count++;
          }
          return count;
        },
        uploadDirectory: async (dir, prefix) => {
          objects.set(`${prefix}/index.html`, fs.readFileSync(path.join(dir, 'index.html')));
          return 1;
        },
      },
      builder: { build: async dir => {
        fs.mkdirSync(path.join(dir, 'dist'));
        fs.writeFileSync(path.join(dir, 'dist', 'index.html'), '<h1>Built app</h1>');
      } },
    });
    assert.equal(statuses.get(id), 'deployed');
    const page = await request(handlerPort, '/', `${id}.localhost`);
    assert.equal(page.status, 200);
    assert.match(page.body, /Built app/);
  } finally {
    uploadServer.close();
    handlerServer.close();
    fs.rmSync(workDir, { recursive: true, force: true });
  }
});
