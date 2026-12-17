import crypto from "node:crypto";
import { GithubUser } from "./auth";

export interface OAuthClient {
  authorizationUrl(state: string, verifier: string): string;
  exchangeCode(code: string, verifier: string): Promise<GithubUser>;
}

export function newVerifier(): string { return crypto.randomBytes(32).toString("base64url"); }

export class GitHubOAuthClient implements OAuthClient {
  constructor(
    private readonly clientId: string,
    private readonly clientSecret: string,
    private readonly callbackUrl: string
  ) {}

  authorizationUrl(state: string, verifier: string): string {
    const url = new URL("https://github.com/login/oauth/authorize");
    url.searchParams.set("client_id", this.clientId);
    url.searchParams.set("redirect_uri", this.callbackUrl);
    url.searchParams.set("state", state);
    url.searchParams.set("scope", "read:user");
    url.searchParams.set("code_challenge_method", "S256");
    url.searchParams.set("code_challenge", crypto.createHash("sha256").update(verifier).digest("base64url"));
    return url.toString();
  }

  async exchangeCode(code: string, verifier: string): Promise<GithubUser> {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 10_000);
    try {
      const tokenResponse = await fetch("https://github.com/login/oauth/access_token", {
        method: "POST",
        headers: { Accept: "application/json", "Content-Type": "application/json" },
        body: JSON.stringify({ client_id: this.clientId, client_secret: this.clientSecret, code,
          redirect_uri: this.callbackUrl, code_verifier: verifier }),
        signal: controller.signal,
      });
      if (!tokenResponse.ok) throw new Error("GitHub token exchange failed");
      const tokenData = await tokenResponse.json() as { access_token?: unknown; error?: unknown };
      if (tokenData.error || typeof tokenData.access_token !== "string") throw new Error("GitHub token exchange failed");
      const userResponse = await fetch("https://api.github.com/user", {
        headers: { Authorization: `Bearer ${tokenData.access_token}`, Accept: "application/vnd.github+json",
          "User-Agent": "NebulaHost" },
        signal: controller.signal,
      });
      if (!userResponse.ok) throw new Error("GitHub user lookup failed");
      const user = await userResponse.json() as { id?: unknown; login?: unknown };
      if (typeof user.id !== "number" || !Number.isSafeInteger(user.id) || user.id <= 0 ||
          typeof user.login !== "string" || !/^[A-Za-z0-9-]{1,39}$/.test(user.login)) {
        throw new Error("Invalid GitHub user profile");
      }
      return { id: String(user.id), login: user.login };
    } finally { clearTimeout(timeout); }
  }
}
