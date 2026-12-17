> Historical pre-cutover design notes. The root `README.md` is authoritative for the live MVP architecture, URLs and operations.

# NebulaHost architecture and operations

## Current system

`frontend` submits a GitHub repository URL to `upload-service`. The uploader validates the URL, clones a shallow public repository, skips Git internals and symlinks, enforces a 2,000 file and 100 MiB upload limit, stores source objects under `output/<id>/` in Cloudflare R2, and queues the ID in Redis. `deploy-service` takes the job into a processing list, downloads the source, builds it, uploads artifacts under `dist/<id>/`, and updates Redis status. `request-handler` maps `<id>.prashant.mytunnel.org` to those artifacts, including SPA fallback.

Redis persists in a Docker volume with AOF enabled in the proposed Compose setup. The worker requeues IDs stranded in its processing list after a crash. This assumes exactly one worker; multiple workers require per-worker leases and stale lease detection. Build retries apply to R2 transfers, not untrusted build commands. A crash during artifact upload can leave partial objects, so public intake stays closed.

## Security gate

The production NGINX configuration returns 503 for `/api/deploy`; Compose does not start the builder. Local unisolated builds cannot be selected by the worker entrypoint. The Docker runner restricts network, capabilities, CPU, memory, PIDs and write access, and avoids install scripts. It uses offline `npm ci`, which requires a trusted dependency cache and a lockfile. That cache is not implemented. Running the worker container with the host Docker socket would grant it excessive host control; do not add that mount. Design and test a dedicated build host or stronger sandbox with controlled package egress, no cloud credentials inside the sandbox, a separate writable workspace, disk quota, and container cleanup before opening intake. Git clone still needs a hard network and disk quota before it is safe for anonymous public use.

GitHub OAuth, Redis-backed sessions, deployment ownership, a numeric-ID admin allowlist, and atomic per-user Redis rate limits are implemented. See [GitHub OAuth setup](github-oauth.md). R2 credentials are service environment variables and are not passed to build commands. Use distinct, narrowly scoped R2 credentials per service in production. Never commit service `.env.production` files or certificate private keys.

The frontend image build currently reports 15 npm audit findings across all dependencies; `npm audit --omit=dev` reports three moderate findings. The shipped frontend image contains compiled static assets and NGINX, but dependency updates and a repeat audit are required before release.

## Proposed AWS footprint

`infra/terraform` describes one EC2 host in `ap-south-1`, a 30 GiB encrypted gp3 disk, an SSM instance role, ports 80/443 only, ECR repositories, and a GitHub OIDC role limited to the repository's `production` environment. No resources have been created. The EC2 instance has a changing public IPv4 address; arrange a stable address or reliable Dynu updater before DNS cutover. The publishing workflow is manual and pushes immutable SHA-tagged images; it does not roll out containers. A separate approved rollout with pinned digests, health checks and rollback is still needed.

The default `t3.small` is only a cost placeholder. Size the build host separately based on measured CPU, memory, disk and concurrent build limits. Keep `production` as a GitHub Environment with required reviewers. Set `AWS_PUBLISH_ROLE_ARN` to Terraform's output only after review. If a GitHub OIDC provider already exists in the account, import it into Terraform state instead of creating a duplicate.

## HTTPS and Dynu

The planned certificate must include `nebula.prashant.mytunnel.org` and `*.prashant.mytunnel.org`. Wildcard issuance requires ACME DNS-01. Dynu documents TXT updates for `_acme-challenge` and has an API; lego has a Dynu DNS provider. These establish a plausible automated renewal path, but do **not** prove that this particular `mytunnel.org` subdomain permits the required TXT record through the account. Test record creation and a staging ACME issuance with the domain owner before relying on it. A DNS wildcard A record alone is insufficient. Store the resulting full chain and private key under `infra/certs/` on the server, renew with a scheduled ACME client, and reload NGINX after a successful renewal. Monitor certificate expiration. Do not put Dynu API credentials in a public container.

References: [Let's Encrypt DNS-01](https://letsencrypt.org/docs/challenge-types/), [Dynu API](https://www.dynu.com/support/api), [Dynu TXT update documentation](https://downloads.dynu.com/DynamicDNS/IPUpdateClient/NSUpdate), [lego Dynu provider](https://go-acme.github.io/lego/dns/dynu/).

## Deployment procedure after security approval

1. Review Terraform plan using AWS profile `event-booking` and region `ap-south-1`. Select a current Amazon Linux AMI and set `github_repository` and `ami_id`. Do not apply until approved.
2. Configure the GitHub `production` environment, OIDC role variable, R2 service credentials, Dynu DNS and ACME renewal. Test staging certificate and renewal.
3. Complete build sandbox, clone quotas and artifact publication gate. Test a malicious repository that attempts metadata, Redis and R2 access; verify all attempts fail. Then replace NGINX's `/api/deploy` 503 with a proxied route.
4. Build and scan images; pin image digests. Install Docker and Compose on the host via SSM. Set service-specific `.env.production` files with restrictive permissions. Install TLS files. Start services and verify `/health`, `/ready`, OAuth, a test deployment and wildcard routing before switching public DNS.
5. Record deployed image digests and configuration revision. Monitor queue depth, processing list, failure counts, Redis persistence, disk usage, certificate expiry and cloud spend.

## Rollback and recovery

Keep the previous image digests and previous NGINX config. To stop intake, restore the `/api/deploy` 503 rule and reload NGINX. To roll back application code, redeploy the previous pinned images, run health checks, then verify a known deployment URL. Do not erase the Redis volume or R2 bucket during rollback. A single worker can requeue jobs stranded in `build-processing` on restart; inspect `status` and both queue lists after a crash to avoid duplicate work. Take an encrypted Redis volume snapshot and verify restoration before production use. Artifact uploads are not atomic yet, so quarantine IDs with incomplete `dist/<id>/` and rebuild them before restoring traffic. Roll back Terraform only after preserving state, data and credentials.

## Cost estimate

At an indicative `t3.small` on-demand rate near $0.0224/hour in Mumbai, a 730-hour month is about $16.35 for compute. One public IPv4 adds about $3.65/month at $0.005/hour. A 30 GiB gp3 volume, ECR storage, data transfer, R2 usage and taxes add cost. Plan roughly $25–40/month for an idle single-host prototype before substantial traffic or build load; verify a current AWS Pricing Calculator estimate and account credits before approval. The roughly $99 credit balance and June 2027 Free Plan expiry are user-reported, not queried here. Sources: [EC2 rate comparison](https://instancefinder.com/aws/i/t3.small.html), [AWS IPv4 pricing](https://aws.amazon.com/vpc/pricing/), [R2 pricing](https://developers.cloudflare.com/r2/pricing/).
