import { createClient, RedisClientType } from "redis";

export type DeploymentStatus = "uploading" | "uploaded" | "building" | "deployed" | "failed";

export interface QueueAdapter {
  connect(): Promise<void>;
  close(): Promise<void>;
  ping(): Promise<boolean>;
  setStatus(id: string, status: DeploymentStatus): Promise<void>;
  getStatus(id: string): Promise<DeploymentStatus | null>;
  enqueueBuild(id: string): Promise<void>;
  acquireConcurrencySlot(maxConcurrent: number): Promise<boolean>;
  releaseConcurrencySlot(): Promise<void>;
}

const STATUS_HASH_KEY = "status";
const BUILD_QUEUE_KEY = "build-queue";
const ACTIVE_UPLOADS_KEY = "active-uploads";

export class RedisQueueAdapter implements QueueAdapter {
  private readonly client: RedisClientType;

  constructor(redisUrl: string) {
    this.client = createClient({ url: redisUrl });
  }

  async connect(): Promise<void> {
    if (!this.client.isOpen) {
      await this.client.connect();
    }
  }

  async close(): Promise<void> {
    if (this.client.isOpen) {
      await this.client.quit();
    }
  }

  async ping(): Promise<boolean> {
    const res = await this.client.ping();
    return res === "PONG";
  }

  async setStatus(id: string, status: DeploymentStatus): Promise<void> {
    await this.client.hSet(STATUS_HASH_KEY, id, status);
  }

  async getStatus(id: string): Promise<DeploymentStatus | null> {
    const value = await this.client.hGet(STATUS_HASH_KEY, id);
    if (!value) return null;
    return value as DeploymentStatus;
  }

  async enqueueBuild(id: string): Promise<void> {
    await this.client.lPush(BUILD_QUEUE_KEY, id);
  }

  async acquireConcurrencySlot(maxConcurrent: number): Promise<boolean> {
    const current = await this.client.incr(ACTIVE_UPLOADS_KEY);
    // Safety TTL prevents permanent slot leaks if the process crashes mid-upload.
    await this.client.expire(ACTIVE_UPLOADS_KEY, 300);
    if (current > maxConcurrent) {
      await this.client.decr(ACTIVE_UPLOADS_KEY);
      return false;
    }
    return true;
  }

  async releaseConcurrencySlot(): Promise<void> {
    const remaining = await this.client.decr(ACTIVE_UPLOADS_KEY);
    if (remaining < 0) {
      await this.client.set(ACTIVE_UPLOADS_KEY, "0");
    }
  }
}
