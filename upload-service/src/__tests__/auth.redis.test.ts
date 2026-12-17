import assert from "node:assert/strict";
import { it } from "node:test";
import { RedisAuthStore, newToken } from "../auth";

it("persists and consumes OAuth state, sessions, owners, and per-user limits in Redis", {
  skip: !process.env.REDIS_URL_TEST,
}, async () => {
  const store = new RedisAuthStore(process.env.REDIS_URL_TEST!);
  await store.connect();
  try {
    const state = newToken();
    await store.saveOAuthState(state, "verifier");
    assert.equal(await store.consumeOAuthState(state), "verifier");
    assert.equal(await store.consumeOAuthState(state), null);

    const token = newToken();
    const user = { id: String(Date.now()), login: "redis-test" };
    await store.createSession(token, user, 60);
    assert.deepEqual(await store.getSession(token), user);
    assert.equal(await store.getSession(newToken()), null);
    await store.deleteSession(token);
    assert.equal(await store.getSession(token), null);

    const deploymentId = newToken().slice(0, 8).toLowerCase().replace(/[^a-z0-9]/g, "a");
    await store.setOwner(deploymentId, user.id);
    assert.equal(await store.getOwner(deploymentId), user.id);
    await assert.rejects(() => store.setOwner(deploymentId, "other"));
    assert.equal(await store.takeRateLimit(user.id, 10_000), 1);
    assert.equal(await store.takeRateLimit(user.id, 10_000), 2);
  } finally {
    await store.close();
  }
});
