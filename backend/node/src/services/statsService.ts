import LegalResource from '../models/LegalResource';
import Lawyer from '../models/Lawyer';
import { createClient } from 'redis';

const redisUrl = process.env.REDIS_URL;
export const INSTANCE_ID = `${process.pid}-${Math.random().toString(36).slice(2, 8)}`;

type MinimalRedisClient = ReturnType<typeof createClient>;
let redisClient: MinimalRedisClient | null = null;
let redisSubClient: MinimalRedisClient | null = null;
let redisSubConnectPromise: Promise<MinimalRedisClient | null> | null = null;
let isRedisConnected = false;
const channelListeners = new Map<string, Set<(payload: string) => void>>();

if (redisUrl) {
  redisClient = createClient({ url: redisUrl });
  redisClient.on('error', (err: Error) => {
    console.error('Redis client error:', err.message);
    isRedisConnected = false;
  });
  redisClient.on('ready', () => {
    console.log('✅ Redis connected successfully.');
    isRedisConnected = true;
  });
  redisClient.on('end', () => {
    isRedisConnected = false;
  });
  redisClient.connect().catch((err: Error) => {
    console.warn('⚠️ Failed to connect to Redis. Falling back to in-memory cache.', err.message);
    isRedisConnected = false;
  });
}

const MAX_CACHE_SIZE = 500;
const inMemoryCache: Map<string, { data: any; expiry: number }> = new Map();

/** Evict oldest entries when cache exceeds max size (simple LRU approximation) */
function evictIfNeeded(): void {
  if (inMemoryCache.size <= MAX_CACHE_SIZE) return;
  const now = Date.now();
  // First pass: remove expired entries
  for (const [key, item] of inMemoryCache) {
    if (item.expiry <= now) {
      inMemoryCache.delete(key);
    }
  }
  // Second pass: if still over limit, remove oldest entries
  if (inMemoryCache.size > MAX_CACHE_SIZE) {
    const excess = inMemoryCache.size - MAX_CACHE_SIZE;
    const keysToRemove = Array.from(inMemoryCache.keys()).slice(0, excess);
    for (const key of keysToRemove) {
      inMemoryCache.delete(key);
    }
  }
}

export async function getCache(key: string): Promise<any> {
  if (isRedisConnected && redisClient) {
    try {
      const data = await redisClient.get(key);
      if (data) return JSON.parse(data);
    } catch (err) {
      console.warn(`Redis getCache error for key ${key}:`, err);
    }
  }
  const item = inMemoryCache.get(key);
  if (item && item.expiry > Date.now()) {
    return item.data;
  }
  if (item) {
    inMemoryCache.delete(key); // Clean up expired
  }
  return null;
}

export async function setCache(key: string, data: any, ttlSeconds: number = 600): Promise<void> {
  if (isRedisConnected && redisClient) {
    try {
      await redisClient.setEx(key, ttlSeconds, JSON.stringify(data));
      return;
    } catch (err) {
      console.warn(`Redis setCache error for key ${key}:`, err);
    }
  }
  inMemoryCache.set(key, {
    data,
    expiry: Date.now() + (ttlSeconds * 1000)
  });
  evictIfNeeded();
}

/** Delete one or more cache keys from both in-memory L1 and shared Redis L2 caches. */
export async function deleteCacheKeys(keys: string[]): Promise<void> {
  for (const key of keys) {
    inMemoryCache.delete(key);
  }
  if (isRedisConnected && redisClient && keys.length > 0) {
    try {
      await redisClient.del(keys);
    } catch (err) {
      console.warn('Redis deleteCacheKeys warning:', err instanceof Error ? err.message : err);
    }
  }
}

/** Publish a cross-instance cache invalidation broadcast when Redis is connected. */
export async function publishCacheInvalidation(channel: string, senderId: string = INSTANCE_ID): Promise<void> {
  if (!isRedisConnected || !redisClient) return;
  try {
    await redisClient.publish(channel, senderId);
  } catch (err) {
    console.warn(`Redis publish invalidation warning [${channel}]:`, err instanceof Error ? err.message : err);
  }
}

/** Subscribe once to cross-instance cache invalidations (no-op unless REDIS_URL is configured). */
export function subscribeCacheInvalidation(channel: string, onRemoteInvalidate: () => void): void {
  if (!redisUrl || !redisClient) return;

  let listeners = channelListeners.get(channel);
  const isFirstForChannel = !listeners;
  if (!listeners) {
    listeners = new Set();
    channelListeners.set(channel, listeners);
  }
  listeners.add(() => onRemoteInvalidate());

  const ensureSubClient = (): Promise<MinimalRedisClient | null> => {
    if (redisSubConnectPromise) return redisSubConnectPromise;
    if (!redisClient) return Promise.resolve(null);

    const sub = redisClient.duplicate();
    sub.on('error', (err: Error) => {
      console.warn('Redis subscriber error:', err.message);
    });
    redisSubConnectPromise = sub
      .connect()
      .then(() => {
        redisSubClient = sub;
        return sub;
      })
      .catch((err: Error) => {
        console.warn('Redis subscriber connect failed:', err.message);
        redisSubConnectPromise = null;
        return null;
      });
    return redisSubConnectPromise;
  };

  void ensureSubClient()
    .then(async (sub) => {
      if (sub && isFirstForChannel) {
        await sub.subscribe(channel, (message: string) => {
          if (message === INSTANCE_ID) return;
          const handlers = channelListeners.get(channel);
          if (!handlers) return;
          for (const fn of handlers) {
            fn(message);
          }
        });
      }
    })
    .catch((err: unknown) => {
      console.warn(`Redis subscribe warning [${channel}]:`, err instanceof Error ? err.message : err);
    });
}

export async function incrRateLimitKey(key: string, windowSeconds: number): Promise<{ count: number; ttlSeconds: number }> {
  if (isRedisConnected && redisClient) {
    try {
      const count = await redisClient.incr(key);
      if (count === 1) {
        await redisClient.expire(key, windowSeconds);
      }
      const ttl = await redisClient.ttl(key);
      return { count, ttlSeconds: ttl > 0 ? ttl : windowSeconds };
    } catch (err) {
      console.warn(`Redis rate limit error for key ${key}:`, err);
    }
  }

  // In-memory fallback
  const now = Date.now();
  const item = inMemoryCache.get(key);
  if (!item || item.expiry <= now) {
    const expiry = now + (windowSeconds * 1000);
    inMemoryCache.set(key, { data: 1, expiry });
    return { count: 1, ttlSeconds: windowSeconds };
  }
  item.data += 1;
  const ttlSeconds = Math.max(1, Math.ceil((item.expiry - now) / 1000));
  return { count: item.data, ttlSeconds };
}

export interface PlatformStats {
  legalClinics: number;
  distCourts: number;
  verifiedLawyers: number;
  cityLawyers?: number;
  cityClinics?: number;
}

function escapeRegex(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export async function getPlatformStats(city?: string): Promise<PlatformStats> {
  const cleanCity = city ? city.trim().toLowerCase().slice(0, 60) : '';
  const cacheKey = cleanCity ? `legal:help:stats:${encodeURIComponent(cleanCity)}` : 'legal:help:stats:global';
  const cached = await getCache(cacheKey);
  if (cached) {
    return cached;
  }

  const queries: Promise<any>[] = [
    LegalResource.countDocuments({ type: 'LegalAid' }),
    LegalResource.countDocuments({ type: 'Court' }),
    Lawyer.countDocuments({ isVerified: true })
  ];

  if (cleanCity) {
    const escapedCity = escapeRegex(cleanCity);
    const cityRegex = new RegExp(`^${escapedCity}$`, 'i');
    queries.push(Lawyer.countDocuments({ city: cityRegex, isVerified: true }));
    queries.push(LegalResource.countDocuments({ city: cityRegex }));
  }

  const results = await Promise.all(queries);

  const stats: PlatformStats = {
    legalClinics: results[0] || 0,
    distCourts: results[1] || 0,
    verifiedLawyers: results[2] || 0,
    ...(cleanCity ? { cityLawyers: results[3] || 0, cityClinics: results[4] || 0 } : {})
  };

  await setCache(cacheKey, stats, 300);
  return stats;
}

/** Gracefully closes primary & pub/sub Redis clients during shutdown. */
export async function closeRedis(): Promise<void> {
  const clients = [redisSubClient, redisClient].filter((c): c is MinimalRedisClient => Boolean(c));
  await Promise.allSettled(
    clients.map(async (client) => {
      try {
        if (client.isOpen && typeof client.quit === 'function') {
          await client.quit();
        } else if (typeof client.disconnect === 'function') {
          await client.disconnect();
        }
      } catch {
        // Ignore teardown errors
      }
    })
  );
  redisSubClient = null;
  redisSubConnectPromise = null;
  isRedisConnected = false;
}