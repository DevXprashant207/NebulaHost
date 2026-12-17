# NebulaHost

NebulaHost is a Vercel-style MVP that turns a public React GitHub repository into a live site on an isolated subdomain. A dark React dashboard handles GitHub sign-in, submission and status; the build and serving pipeline runs as separate services.

## Live URLs

- Dashboard: <https://nebula.prashantdev.site/>
- API base: <https://nebula.prashantdev.site/api/>
- Verified deployment: <https://s98ohtos.nebula.prashantdev.site/>
- Deployment namespace: `https://<deployment-id>.nebula.prashantdev.site/`

The example deployment was produced from `https://github.com/DevXprashant207/portfolio_`.

## Architecture

| Component | Role |
| --- | --- |
| `frontend/` | Vite/React dashboard. Builds deployment URLs as `https://<id>.nebula.prashantdev.site/`; localhost uses `http://<id>.localhost:3001`. |
| `upload-service/` | GitHub OAuth, Redis sessions, ownership, rate limits, public-repo validation, shallow clone, source upload to R2, queue enqueue. Listens on `3000`. |
| `deploy-service/` | Single Redis queue worker. Atomically claims IDs with `LMOVE`, builds in an isolated Docker sandbox, uploads artifacts to R2, updates status. Health endpoint on `3002`. |
| `request-handler/` | Serves artifacts from R2 using the deployment subdomain in the `Host` header. Health endpoint on `3001`. |
| Redis | Queue (`build-queue`, `build-processing`), deployment `status` hash, sessions, owners and rate counters. AOF persistence is recommended. |
| Cloudflare R2 | `output/<id>/` holds downloaded source; `dist/<id>/` holds published static artifacts. |
| NGINX | Terminates TLS, serves the dashboard and `/api/`, and proxies `*.nebula.prashantdev.site` to `request-handler`. |

Production services are managed by systemd as `nebulahost-upload-service.service`, `nebulahost-deploy-service.service` and `nebulahost-request-handler.service` under `/opt/nebulahost`. `infra/nginx.conf` mirrors the live routing.

## Deployment workflow

1. Sign in with GitHub on the dashboard. The OAuth flow uses PKCE and an exact configured callback; the browser receives only an opaque session cookie.
2. Submit a public HTTPS GitHub repository URL to `POST /api/deploy`.
3. `upload-service` validates the URL, rejects embedded credentials/query/fragment, clones shallowly, strips Git metadata and symlinks, enforces file-count/size limits, writes source to R2, sets status to `uploaded`, and pushes the ID into `build-queue`.
4. `deploy-service` claims one ID at a time into `build-processing`, sets `building`, logs each stage, runs the build in Docker, writes artifacts to R2, and sets `deployed` or `failed`. Startup recovery requeues IDs stranded in `build-processing`.
5. The dashboard polls `GET /api/status?id=<id>` and reveals the live URL when status is `deployed`.
6. Requests to `https://<id>.nebula.prashantdev.site/` are routed by NGINX to `request-handler`, which serves the R2 artifacts with SPA fallback.

## Security controls

- HTTPS-only GitHub URL validation; no credentials, queries, fragments or non-GitHub hosts.
- GitHub OAuth with PKCE, fixed redirect URI, hashed opaque Redis sessions, and `HttpOnly`, `SameSite=Lax`, `Secure` cookies on HTTPS.
- Deployment ownership checks plus a numeric GitHub ID admin allowlist; other users cannot read another user's deployment status.
- Atomic per-user Redis rate limiting and origin checks on intake.
- Clone hardening: shallow clone, no `.git`, no symlinks, file-count and byte limits.
- Path sanitization in the request handler; `..`, backslashes and null bytes are rejected.
- Isolated builds: no network, read-only root filesystem, dropped capabilities, `no-new-privileges`, CPU/PID limits, 512 MiB memory and 128 MiB tmpfs.
- Sanitized build environment: host R2/Redis credentials are removed; builds use a writable npm cache, trusted offline dependency cache and lockfile only.
- Service-specific R2 credentials are supplied through ignored `.env.production` files and are never passed into build containers.
- Repository secrets, Terraform state, environment-specific Terraform variables, private keys and certificates are gitignored. The committed `.env*.example` files contain placeholders only.

## Setup

### Local development

Requirements: Node.js 18+ (22+ recommended), npm, Docker and Redis.

```bash
cp upload-service/.env.example upload-service/.env
cp deploy-service/.env.example deploy-service/.env
cp request-handler/.env.example request-handler/.env
cp frontend/.env.example frontend/.env
# Fill the copied files with local Redis/R2/OAuth values; never commit them.

docker run -d --name nebulahost-redis -p 6379:6379 redis:7-alpine
npm install
npm test
npm run build
npm run lint
npm --prefix frontend run dev
```

For OAuth locally, add `http://localhost:5173/api/auth/github/callback` as an exact callback URL in the GitHub OAuth App.

### Production

1. Keep application files under `/opt/nebulahost`.
2. Create ignored service env files from `upload-service/.env.production.example`, `deploy-service/.env.example` and `request-handler/.env.production.example`; fill R2 and OAuth values on the server only.
3. Run the three systemd services and confirm `/health` on ports `3000`, `3001` and `3002`.
4. Install `infra/nginx.conf` as `/etc/nginx/nginx.conf` and reload NGINX.
5. Use the Let’s Encrypt wildcard certificate paths below. Do not expose service ports publicly; NGINX is the only public entry point.

## Wildcard certificate and renewal

A wildcard certificate was issued with Let’s Encrypt DNS-01 validation:

- Certificate name: `nebula-wildcard`
- Covers: `*.nebula.prashantdev.site`
- Full chain: `/etc/letsencrypt/live/nebula-wildcard/fullchain.pem`
- Private key: `/etc/letsencrypt/live/nebula-wildcard/privkey.pem`
- Expires: **2027-03-17** (`notAfter=Mar 17 11:01:05 2027 GMT`)

The ACME TXT record required for renewal is `_acme-challenge.nebula.prashantdev.site` in Hostinger DNS. Stable manual hooks are installed at:

- `/opt/nebulahost/scripts/wildcard-auth.sh`
- `/opt/nebulahost/scripts/wildcard-cleanup.sh`

Renewal is currently manual; `certbot.timer` is inactive and no Hostinger DNS API token is configured. To renew:

```bash
sudo certbot renew --cert-name nebula-wildcard --force-renewal
# When the auth hook writes the new value to /opt/nebulahost/certbot/validation.txt,
# publish it as the Hostinger TXT record above.
sudo touch /opt/nebulahost/certbot/continue
sudo systemctl reload nginx
```

Do not reload NGINX until renewal succeeds. Provide a Hostinger DNS API token if fully automated DNS-01 renewal is desired.

## Known limitations

- Wildcard TLS renewal requires manual Hostinger TXT publication; no DNS API automation is configured.
- `deploy-service` is a single worker with startup recovery, not distributed leases. Running multiple workers requires lease/stale-lease detection.
- Production currently runs Node.js 18.20.8; AWS SDK v3 emits a future-version warning and Node 22+ is recommended.
- Compose does not start `deploy-service`; the production worker runs as a systemd process that invokes Docker locally.
- Artifact uploads are not transactional; a crash mid-upload can leave partial `dist/<id>/` objects that should be rebuilt.
- Rotate the GitHub OAuth client secret if the value previously shared in chat has not already been replaced.
- The frontend build reports a large-chunk warning; it does not affect functionality.
- Files in `docs/` are pre-cutover design notes; this README is authoritative for the MVP.

## Validation

`npm test`, `npm run build` and `npm run lint` pass locally. `git diff --check` is clean. No credentials or private keys were found in tracked or untracked source files; `.env.production` files, Terraform state/TF vars and certificate/key files are excluded by `.gitignore`.
