> Historical setup notes; callback URLs, env files and security controls are summarized in the root `README.md`.

# GitHub OAuth setup

The upload service owns the OAuth flow. The frontend and API use the same origin under `/api`; NGINX and the Vite dev server proxy `/api/*` to upload-service and remove the `/api` prefix. The browser never receives the GitHub client secret or an OAuth access token. The service exchanges a one-time code with PKCE, reads the GitHub numeric user ID, discards the access token, and stores an opaque hashed session token in Redis. Session cookies are HttpOnly, SameSite=Lax, and Secure on HTTPS.

## Callback URLs

Production: `https://nebula.prashantdev.site/api/auth/github/callback`

Local: `http://localhost:5173/api/auth/github/callback`

Add the local URL as a **second exact callback URL** in the GitHub OAuth App settings. Keep wildcard matching disabled for both. GitHub currently supports multiple OAuth App callback URLs and requires exact matching when wildcard matching is disabled ([GitHub documentation](https://docs.github.com/en/apps/oauth-apps/building-oauth-apps/authorizing-oauth-apps)). The app explicitly sends its configured callback as `redirect_uri`; no host header or query parameter can choose another destination. Vite uses port 5173 with `strictPort`, so a different port will fail instead of silently changing the callback.

## Credentials and configuration

For local testing, copy `upload-service/.env.example` to ignored `upload-service/.env` and enter your actual `GITHUB_CLIENT_ID` and `GITHUB_CLIENT_SECRET` there. Set `APP_ORIGIN=http://localhost:5173` and `GITHUB_CALLBACK_URL=http://localhost:5173/api/auth/github/callback`. Fill the existing R2 variables and run Redis, upload-service and the Vite frontend. No GitHub credential belongs in `frontend/.env`, `VITE_*`, a Docker build argument, or a tracked file.

For production, copy `upload-service/.env.production.example` to ignored `upload-service/.env.production` on the server and enter the actual OAuth and R2 values there. Compose loads that file only into upload-service. `request-handler/.env.production` contains only its R2 values. Configure `ADMIN_GITHUB_IDS` as a comma-separated list of numeric GitHub user IDs, obtainable from `/api/auth/me` after sign-in. An empty list grants no admin access. `SESSION_TTL_SECONDS` defaults to seven days; `RATE_LIMIT_MAX` applies per authenticated GitHub user within `RATE_LIMIT_WINDOW_MS` using an atomic Redis counter.

GitHub login starts at `/api/auth/github`; `/api/auth/me` reports the signed-in user; `/api/auth/logout` revokes the Redis session. Every deployment records its owner before uploading. The owner and configured admins can read `/api/status`; other users receive 404. Deployment websites remain public. Legacy deployments without owner records are not exposed through the status API. Redis AOF persistence is needed to retain ownership and sessions across restarts.

Production NGINX still returns 503 for `/api/deploy` and Compose still excludes the build worker until the separate sandbox safety gate is complete. OAuth completion alone does not authorize opening deployment intake. Since the OAuth client secret was shared in a chat, rotate it before production rollout and place the replacement only in the ignored production environment file.
