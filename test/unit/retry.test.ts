import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { StellarSafeError } from "../../src/index.js";
import { isTransientError, sleep, withRetry } from "../../src/retry.js";

describe("isTransientError", () => {
  it.each([
    [{ response: { status: 503 } }, true],
    [{ status: 429 }, true],
    [{ response: { status: 400 } }, false],
    [{ code: "ECONNRESET" }, true],
    [{ name: "TimeoutError" }, true],
    [{ code: -32004, message: "preflight queue full; retry later" }, true],
    [{ code: -32602, message: "invalid parameters" }, false],
    [Object.assign(new TypeError("fetch failed"), { cause: { code: "ECONNREFUSED" } }), true],
    [new TypeError("x is not a function"), false],
    [new StellarSafeError("RPC_ERROR", "x"), false],
    ["string", false],
    [null, false],
  ])("%j → %s", (err, expected) => {
    expect(isTransientError(err)).toBe(expected);
  });
});

describe("withRetry", () => {
  describe("retry delays", () => {
    const now = Date.UTC(2026, 0, 1);

    beforeEach(() => {
      vi.useFakeTimers({ now });
      vi.spyOn(Math, "random").mockReturnValue(0.5);
    });

    afterEach(() => {
      vi.useRealTimers();
      vi.restoreAllMocks();
    });

    it.each([
      ["seconds", { response: { status: 429, headers: { "retry-after": "2" } } }, 2000],
      [
        "HTTP date",
        { status: 503, headers: new Headers({ "Retry-After": "Thu, 01 Jan 2026 00:00:01 GMT" }) },
        1000,
      ],
      ["capped seconds", { status: 429, headers: { "Retry-After": "60" } }, 2500],
      [
        "capped HTTP date",
        { status: 429, headers: { "RETRY-AFTER": "Thu, 01 Jan 2026 00:01:00 GMT" } },
        2500,
      ],
      ["zero seconds", { status: 429, headers: { "Retry-After": "0" } }, 0],
      [
        "past HTTP date",
        { status: 429, headers: { "Retry-After": "Wed, 31 Dec 2025 23:59:59 GMT" } },
        0,
      ],
    ])("uses Retry-After without jitter for %s", async (_, error, expectedMs) => {
      const fn = vi.fn().mockRejectedValueOnce(error).mockResolvedValue("ok");
      const result = withRetry(fn, { maxDelayMs: 2500 });
      await vi.runAllTimersAsync();
      await expect(result).resolves.toBe("ok");
      expect(Date.now() - now).toBe(expectedMs);
    });

    it.each(["-1", "not a date"])(
      "keeps jittered backoff for missing then invalid Retry-After (%s)",
      async (value) => {
        const fn = vi
          .fn()
          .mockRejectedValueOnce({ status: 429, headers: new Headers() })
          .mockRejectedValueOnce({ status: 503, headers: { "Retry-After": value } })
          .mockResolvedValue("ok");
        const result = withRetry(fn, { baseDelayMs: 200 });
        await vi.advanceTimersByTimeAsync(99);
        expect(fn).toHaveBeenCalledTimes(1);
        await vi.advanceTimersByTimeAsync(1);
        expect(fn).toHaveBeenCalledTimes(2);
        await vi.runAllTimersAsync();
        await expect(result).resolves.toBe("ok");
        expect(Date.now() - now).toBe(300);
      },
    );
  });

  it("retries transient errors then succeeds", async () => {
    const fn = vi
      .fn<() => Promise<string>>()
      .mockRejectedValueOnce({ status: 503 })
      .mockRejectedValueOnce({ code: "ETIMEDOUT" })
      .mockResolvedValue("ok");
    await expect(withRetry(fn, { baseDelayMs: 1 })).resolves.toBe("ok");
    expect(fn).toHaveBeenCalledTimes(3);
  });

  it("gives up after the configured retries", async () => {
    const fn = vi.fn().mockRejectedValue({ status: 503 });
    await expect(withRetry(fn, { retries: 2, baseDelayMs: 1 })).rejects.toEqual({ status: 503 });
    expect(fn).toHaveBeenCalledTimes(3);
  });

  it("does not retry permanent errors", async () => {
    const fn = vi.fn().mockRejectedValue({ status: 400 });
    await expect(withRetry(fn, { baseDelayMs: 1 })).rejects.toEqual({ status: 400 });
    expect(fn).toHaveBeenCalledTimes(1);
  });

  it("honours abort signals", async () => {
    const ac = new AbortController();
    ac.abort();
    await expect(withRetry(async () => 1, {}, ac.signal)).rejects.toMatchObject({
      code: "ABORTED",
    });
  });
});

describe("sleep", () => {
  it("aborts early", async () => {
    const ac = new AbortController();
    const p = sleep(10_000, ac.signal);
    ac.abort("stop");
    await expect(p).rejects.toMatchObject({ code: "ABORTED" });
  });

  it("resolves", async () => {
    await expect(sleep(1)).resolves.toBeUndefined();
  });
});
