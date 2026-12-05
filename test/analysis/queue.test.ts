import { describe, expect, it, vi } from "vitest";
import { AnalysisQueue } from "../../src/analysis/queue.js";
import { silentLogger, type Logger } from "../../src/logger.js";

describe("AnalysisQueue", () => {
  it("runs jobs later, not inside enqueue()", async () => {
    const seen: number[] = [];
    const queue = new AnalysisQueue<number>((n) => void seen.push(n), { maxLength: 10, logger: silentLogger });
    queue.enqueue(1);
    queue.enqueue(2);
    expect(seen).toEqual([]); // nothing ran synchronously
    await queue.idle();
    expect(seen).toEqual([1, 2]);
  });

  it("logs a failing job and keeps going", async () => {
    const logger: Logger = { ...silentLogger, error: vi.fn() };
    const seen: number[] = [];
    const queue = new AnalysisQueue<number>(
      async (n) => {
        if (n === 1) throw new Error("sync-style failure");
        if (n === 2) await Promise.reject(new Error("async failure"));
        seen.push(n);
      },
      { maxLength: 10, logger },
    );
    queue.enqueue(1);
    queue.enqueue(2);
    queue.enqueue(3);
    await queue.idle();
    expect(seen).toEqual([3]);
    expect(logger.error).toHaveBeenCalledTimes(2);
  });

  it("drops jobs when full instead of growing", async () => {
    const queue = new AnalysisQueue<number>(() => {}, { maxLength: 2, logger: silentLogger });
    expect(queue.enqueue(1)).toBe(true);
    expect(queue.enqueue(2)).toBe(true);
    expect(queue.enqueue(3)).toBe(false);
    expect(queue.dropped).toBe(1);
    await queue.idle();
    expect(queue.enqueue(4)).toBe(true); // room again after draining
    await queue.idle();
  });

  it("idle() resolves immediately when nothing is queued", async () => {
    const queue = new AnalysisQueue<number>(() => {}, { maxLength: 2, logger: silentLogger });
    await expect(queue.idle()).resolves.toBeUndefined();
  });
});
