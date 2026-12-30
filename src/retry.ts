import { StellarSafeError } from "./errors.js";

/** Retry policy for transient RPC failures. */
export interface RetryOptions {
  /** Extra attempts after the first. Default 3. Set 0 to disable retries. */
  readonly retries?: number;
  /** Delay before the first retry, in ms. Doubles each attempt (with jitter). Default 250. */
  readonly baseDelayMs?: number;
  /** Upper bound on each delay, including Retry-After, in ms. Default 5000. */
  readonly maxDelayMs?: number;
}

const TRANSIENT_STATUS = new Set([408, 425, 429, 500, 502, 503, 504]);
const TRANSIENT_CODES = new Set([
  "ECONNRESET",
  "ECONNREFUSED",
  "ETIMEDOUT",
  "EAI_AGAIN",
  "EPIPE",
  "ENOTFOUND",
  "ECONNABORTED",
  "UND_ERR_SOCKET",
  "UND_ERR_CONNECT_TIMEOUT",
]);

/**
 * Heuristic for errors worth retrying: network failures, timeouts, 429, 5xx and
 * an RPC server that is too busy.
 * Errors from the SDK itself (validation, contract errors) are never retried.
 */
export function isTransientError(err: unknown): boolean {
  if (err instanceof StellarSafeError) return false;
  if (typeof err !== "object" || err === null) return false;
  const e = err as {
    code?: unknown;
    status?: unknown;
    response?: { status?: unknown };
    cause?: unknown;
    name?: unknown;
    message?: unknown;
  };
  const status = typeof e.status === "number" ? e.status : e.response?.status;
  if (typeof status === "number") return TRANSIENT_STATUS.has(status);
  if (typeof e.code === "string" && TRANSIENT_CODES.has(e.code)) return true;
  // JSON-RPC errors arrive with HTTP 200, e.g. -32004 "preflight queue full; retry later".
  if (typeof e.code === "number" && /retry later/i.test(String(e.message))) return true;
  if (e.name === "TimeoutError") return true;
  // fetch() network failures surface as TypeError with the real error in `cause`.
  if (e.name === "TypeError" && e.cause !== undefined) return isTransientError(e.cause);
  return false;
}

/** Sleep for `ms`, rejecting early with an ABORTED error if `signal` fires. */
export function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(abortError(signal));
      return;
    }
    const onAbort = () => {
      clearTimeout(timer);
      reject(abortError(signal as AbortSignal));
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

export function abortError(signal: AbortSignal): StellarSafeError {
  return new StellarSafeError("ABORTED", "Operation aborted", { cause: signal.reason });
}

export function throwIfAborted(signal: AbortSignal | undefined): void {
  if (signal?.aborted) throw abortError(signal);
}

/** Read Retry-After from Fetch-style headers or a plain header object. */
function retryAfterMs(err: unknown): number | undefined {
  const e = err as { headers?: unknown; response?: { headers?: unknown } };
  const headers = e.response?.headers ?? e.headers;
  if (typeof headers !== "object" || headers === null) return undefined;

  const raw: unknown =
    "get" in headers && typeof headers.get === "function"
      ? headers.get("retry-after")
      : Object.entries(headers).find(([key]) => key.toLowerCase() === "retry-after")?.[1];
  if (typeof raw !== "string" && typeof raw !== "number") return undefined;
  const value = String(raw).trim();
  if (/^\d+$/.test(value)) return Number(value) * 1000;

  // HTTP dates start with a weekday. Date.parse also accepts strings like "-1" as dates.
  if (!/^[a-z]{3,9}[ ,]/i.test(value)) return undefined;
  const date = Date.parse(value);
  return Number.isNaN(date) ? undefined : Math.max(0, date - Date.now());
}

/**
 * Retry transient failures using Retry-After when present and valid, otherwise
 * use exponential backoff with full jitter.
 * Non-transient errors are rethrown immediately.
 */
export async function withRetry<T>(
  fn: () => Promise<T>,
  options: RetryOptions = {},
  signal?: AbortSignal,
): Promise<T> {
  const retries = options.retries ?? 3;
  const base = options.baseDelayMs ?? 250;
  const max = options.maxDelayMs ?? 5000;
  for (let attempt = 0; ; attempt++) {
    throwIfAborted(signal);
    try {
      return await fn();
    } catch (err) {
      if (attempt >= retries || !isTransientError(err)) throw err;
      const retryAfter = retryAfterMs(err);
      const delay =
        retryAfter === undefined
          ? Math.random() * Math.min(max, base * 2 ** attempt)
          : Math.min(max, retryAfter);
      await sleep(delay, signal);
    }
  }
}
