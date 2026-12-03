import { describe, expect, it } from 'vitest';
import { simulate } from '../src/core/simulate';
import { summarize } from '../src/core/metrics';
import { generateWorkload } from '../src/workload/generate';
import type { RequestSpec, SimulationConfig } from '../src/core/types';

const base: Omit<SimulationConfig, 'policy'> = { maxActiveRequests: 3, tokenBudgetPerTick: 3, kvCapacityTokens: 1_000 };
const decodeOnly = [4, 10, 6, 3, 7, 5].map((outputTokens, i): RequestSpec => ({ id: `r${i + 1}`, arrivalTime: 0, promptTokens: 0, outputTokens }));

describe('deterministic scheduling core', () => {
  it('allocates paged KV blocks incrementally and records occupancy and release events', () => {
    const result = simulate([{ id: 'p', arrivalTime: 0, promptTokens: 5, outputTokens: 2 }], { ...base, policy: 'continuous', kvCapacityTokens: 16, kvBlockSize: 4, cacheMode: 'paged', tokenBudgetPerTick: 2 });
    expect(result.requests[0].state).toBe('completed');
    expect(result.requests[0].blockTable).toHaveLength(2);
    expect(result.events.filter((event) => event.type === 'block_allocated')).toHaveLength(2);
    expect(result.events.filter((event) => event.type === 'block_released')).toHaveLength(2);
    expect(result.cache?.peakTokenOccupancy).toBe(7);
    expect(result.cache?.peakAllocatedBlocks).toBe(2);
  });

  it('rejects on cache exhaustion and releases partial allocation without deadlock', () => {
    const result = simulate([{ id: 'oom-a', arrivalTime: 0, promptTokens: 4, outputTokens: 4 }, { id: 'oom-b', arrivalTime: 0, promptTokens: 4, outputTokens: 4 }], { ...base, policy: 'continuous', maxActiveRequests: 2, kvCapacityTokens: 8, kvBlockSize: 4, cacheMode: 'paged', tokenBudgetPerTick: 20 });
    expect(result.requests.some((request) => request.state === 'rejected')).toBe(true);
    expect(result.requests[0].promptProcessed).toBe(4);
    expect(result.totalPromptTokens).toBe(8);
    expect(result.events.some((event) => event.type === 'cache_oom')).toBe(true);
    expect(result.events.filter((event) => event.type === 'block_released').length).toBeGreaterThanOrEqual(2);
    expect(result.events.every((event, index) => index === 0 || event.time >= result.events[index - 1].time)).toBe(true);
  });

  it('models contiguous full-sequence reservation separately from paged growth', () => {
    const workload = [{ id: 'c', arrivalTime: 0, promptTokens: 3, outputTokens: 5 }];
    const config = { ...base, policy: 'continuous' as const, kvCapacityTokens: 16, kvBlockSize: 4 };
    const paged = simulate(workload, { ...config, cacheMode: 'paged' });
    const contiguous = simulate(workload, { ...config, cacheMode: 'contiguous' });
    expect(paged.events.find((event) => event.type === 'admitted')?.details?.blockCount).toBe(1);
    expect(contiguous.events.find((event) => event.type === 'admitted')?.details?.blockCount).toBe(2);
    expect(paged.cache?.peakInternalFragmentationTokens).toBeGreaterThanOrEqual(0);
  });

  it('matches the hand-calculated static and work-conserving continuous makespans', () => {
    expect(simulate(decodeOnly, { ...base, policy: 'static' }).makespan).toBe(17);
    expect(simulate(decodeOnly, { ...base, policy: 'continuous' }).makespan).toBe(13);
  });

  it('limits each prefill chunk so decode work can share the tick budget', () => {
    const requests = [{ id: 'a-long-prompt', arrivalTime: 0, promptTokens: 8, outputTokens: 1 }, { id: 'b-decode', arrivalTime: 0, promptTokens: 0, outputTokens: 1 }];
    const chunked = simulate(requests, { ...base, policy: 'continuous', maxActiveRequests: 2, tokenBudgetPerTick: 4, prefillChunkSize: 2 });
    const unchunked = simulate(requests, { ...base, policy: 'continuous', maxActiveRequests: 2, tokenBudgetPerTick: 4 });
    expect(chunked.events.find((event) => event.requestId === 'b-decode' && event.type === 'token_emitted')?.time).toBe(1);
    expect(unchunked.events.find((event) => event.requestId === 'b-decode' && event.type === 'token_emitted')?.time).toBeGreaterThan(1);
    expect(chunked.events.filter((event) => event.requestId === 'a-long-prompt' && event.type === 'prefill_progress').every((event) => Number(event.details?.chunkTokens) <= 2)).toBe(true);
  });

  it('rotates token service order and exposes trace-derived TTFT fairness metrics', () => {
    const requests = [{ id: 'a-prompt-heavy', arrivalTime: 0, promptTokens: 4, outputTokens: 1 }, { id: 'b-decode-heavy', arrivalTime: 0, promptTokens: 0, outputTokens: 4 }];
    const config = { ...base, policy: 'continuous' as const, maxActiveRequests: 2, tokenBudgetPerTick: 1, prefillChunkSize: 1 };
    const fcfs = simulate(requests, config);
    const rotating = simulate(requests, { ...config, tokenOrder: 'round_robin' });
    const fcfsDecode = fcfs.requests.find((request) => request.request.id === 'b-decode-heavy')!;
    const rotatingDecode = rotating.requests.find((request) => request.request.id === 'b-decode-heavy')!;
    expect(rotatingDecode.firstTokenAt).toBeLessThan(fcfsDecode.firstTokenAt!);
    expect(summarize(rotating).ttftJainFairness).toBeGreaterThan(0);
    expect(summarize(rotating).ttftSpread).not.toBeNull();
  });

  it('respects arrivals and starts prompt processing before decoding', () => {
    const result = simulate([{ id: 'late', arrivalTime: 3, promptTokens: 2, outputTokens: 2 }], { ...base, policy: 'continuous' });
    expect(result.events.find((e) => e.type === 'admitted')?.time).toBe(3);
    expect(result.events.filter((e) => e.type === 'prefill_progress')).toHaveLength(1);
    expect(result.events.find((e) => e.type === 'token_emitted')?.time).toBe(5);
    expect(result.makespan).toBe(6);
  });

  it('rejects a request that cannot fit and does not overcommit reserved capacity', () => {
    const result = simulate([
      { id: 'too-big', arrivalTime: 0, promptTokens: 8, outputTokens: 3 },
      { id: 'fits', arrivalTime: 0, promptTokens: 3, outputTokens: 1 },
    ], { policy: 'continuous', maxActiveRequests: 2, tokenBudgetPerTick: 2, kvCapacityTokens: 10 });
    expect(result.requests.find((r) => r.request.id === 'too-big')?.state).toBe('rejected');
    expect(result.requests.find((r) => r.request.id === 'fits')?.state).toBe('completed');
    expect(result.requests.find((r) => r.request.id === 'fits')?.reservedKvTokens).toBe(4);
  });

  it('derives token counts and undefined singleton TPOT from the run', () => {
    const result = simulate([{ id: 'one', arrivalTime: 0, promptTokens: 0, outputTokens: 1 }], {
      policy: 'continuous', maxActiveRequests: 1, tokenBudgetPerTick: 1, kvCapacityTokens: 1,
    });
    const metrics = summarize(result);
    expect(result.totalOutputTokens).toBe(1);
    expect(metrics.meanTpot).toBeNull();
    expect(metrics.meanTtft).toBe(1);
    expect(metrics.outputTokensPerTick).toBe(1);
  });

  it('computes TPOT and end-to-end latency from a multi-token trace', () => {
    const result = simulate([{ id: 'three', arrivalTime: 2, promptTokens: 0, outputTokens: 3 }], {
      policy: 'continuous', maxActiveRequests: 1, tokenBudgetPerTick: 1, kvCapacityTokens: 3,
    });
    const metrics = summarize(result);
    expect(metrics.meanTtft).toBe(1);
    expect(metrics.meanTpot).toBe(1);
    expect(metrics.meanEndToEndLatency).toBe(3);
    expect(result.events.filter((e) => e.type === 'token_emitted').map((e) => e.time)).toEqual([3, 4, 5]);
  });

  it('completes a prompt-only request without inventing an output token', () => {
    const result = simulate([{ id: 'prompt-only', arrivalTime: 0, promptTokens: 2, outputTokens: 0 }], {
      policy: 'continuous', maxActiveRequests: 1, tokenBudgetPerTick: 2, kvCapacityTokens: 2,
    });
    expect(result.totalPromptTokens).toBe(2);
    expect(result.totalOutputTokens).toBe(0);
    expect(result.requests[0].state).toBe('completed');
    expect(result.requests[0].firstTokenAt).toBeUndefined();
  });

  it('is deterministic and rejects invalid configuration', () => {
    const config = { ...base, policy: 'continuous' as const };
    expect(simulate(decodeOnly, config)).toEqual(simulate(decodeOnly, config));
    expect(() => simulate(decodeOnly, { ...config, tokenBudgetPerTick: 0 })).toThrow(/positive integer/);
    expect(() => simulate(decodeOnly, { ...config, prefillChunkSize: 0 })).toThrow(/prefillChunkSize/);
    expect(() => simulate(decodeOnly, { ...config, tokenOrder: 'invalid' as SimulationConfig['tokenOrder'] })).toThrow(/tokenOrder/);
  });

  it('preserves arrival, slot, and per-tick budget invariants across generated workloads', () => {
    const generated = Array.from({ length: 12 }, (_, i): RequestSpec => ({
      id: `case-${i}`, arrivalTime: i % 4, promptTokens: (i * 3) % 5, outputTokens: 2 + (i * 7) % 6,
    }));
    const config: SimulationConfig = { policy: 'continuous', maxActiveRequests: 3, tokenBudgetPerTick: 5, kvCapacityTokens: 64 };
    const result = simulate(generated, config);
    const byId = new Map(result.requests.map((r) => [r.request.id, r]));
    expect(result.requests.every((r) => r.state === 'completed')).toBe(true);
    expect(result.events.every((e) => e.time >= byId.get(e.requestId)!.request.arrivalTime)).toBe(true);

    for (let tick = 0; tick < result.makespan; tick += 1) {
      const occupied = result.requests.filter((r) => r.admittedAt !== undefined && r.admittedAt <= tick && (r.completedAt ?? Infinity) > tick).length;
      expect(occupied).toBeLessThanOrEqual(config.maxActiveRequests);
    }

    const processedByRequest = new Map<string, number>();
    const workByTick = new Map<number, number>();
    for (const event of result.events) {
      if (event.type === 'prefill_progress') {
        const processed = Number(event.details?.processed ?? 0);
        const previous = processedByRequest.get(event.requestId) ?? 0;
        workByTick.set(event.time, (workByTick.get(event.time) ?? 0) + processed - previous);
        processedByRequest.set(event.requestId, processed);
      } else if (event.type === 'token_emitted') {
        workByTick.set(event.time, (workByTick.get(event.time) ?? 0) + 1);
      }
    }
    expect([...workByTick.values()].every((work) => work <= config.tokenBudgetPerTick)).toBe(true);
    expect(result.totalOutputTokens).toBe(result.events.filter((e) => e.type === 'token_emitted').length);
  });
});

describe('seeded workload generator', () => {
  const options = { count: 10, seed: 42, meanInterarrivalTicks: 2, minPromptTokens: 4, maxPromptTokens: 20, minOutputTokens: 2, maxOutputTokens: 12 };
  it('returns byte-for-byte reproducible requests for the same configuration', () => {
    expect(generateWorkload(options)).toEqual(generateWorkload(options));
  });
  it('respects request count, bounds, and monotonic arrival times', () => {
    const requests = generateWorkload(options);
    expect(requests).toHaveLength(options.count);
    expect(requests.every((r) => r.promptTokens >= 4 && r.promptTokens <= 20 && r.outputTokens >= 2 && r.outputTokens <= 12)).toBe(true);
    expect(requests.every((r, i) => i === 0 || r.arrivalTime >= requests[i - 1].arrivalTime)).toBe(true);
    expect(generateWorkload({ ...options, seed: 43 })).not.toEqual(requests);
  });
});
