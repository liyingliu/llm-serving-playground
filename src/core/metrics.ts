import type { RequestResult, SimulationMetrics, SimulationResult } from './types';

const mean = (values: number[]): number | null => values.length ? values.reduce((a, b) => a + b, 0) / values.length : null;

/** Derive summary metrics from the completed result and its emitted-token timestamps. */
export function summarize(result: SimulationResult): SimulationMetrics {
  const completed = result.requests.filter((r) => r.state === 'completed');
  const ttfts = completed.flatMap((r) => r.firstTokenAt === undefined ? [] : [r.firstTokenAt - r.request.arrivalTime]);
  const observedTtfts = result.requests.flatMap((r) => r.firstTokenAt === undefined ? [] : [r.firstTokenAt - r.request.arrivalTime]);
  const inverseTtft = observedTtfts.map((ttft) => 1 / (ttft + 1));
  const inverseSum = inverseTtft.reduce((sum, value) => sum + value, 0);
  const latencies = completed.flatMap((r) => r.completedAt === undefined ? [] : [r.completedAt - r.request.arrivalTime]);
  const tpot = completed.flatMap((r) => {
    if (r.emittedTokens < 2 || r.firstTokenAt === undefined || r.completedAt === undefined) return [];
    return [(r.completedAt - r.firstTokenAt) / (r.emittedTokens - 1)];
  });
  const outputCount = result.totalOutputTokens;
  return {
    completedRequests: completed.length,
    rejectedRequests: result.requests.filter((r) => r.state === 'rejected').length,
    totalPromptTokens: result.totalPromptTokens,
    totalOutputTokens: outputCount,
    makespan: result.makespan,
    meanTtft: mean(ttfts), meanTpot: mean(tpot), meanEndToEndLatency: mean(latencies),
    outputTokensPerTick: result.makespan ? outputCount / result.makespan : 0,
    slotUtilization: slotUtilization(result.requests, result.config.maxActiveRequests, result.makespan),
    peakKvBlockUtilization: result.cache?.totalBlocks ? result.cache.peakAllocatedBlocks / result.cache.totalBlocks : null,
    peakKvTokenUtilization: result.cache?.usableCapacityTokens ? result.cache.peakTokenOccupancy / result.cache.usableCapacityTokens : null,
    peakInternalFragmentationTokens: result.cache?.peakInternalFragmentationTokens ?? null,
    cacheAllocationFailures: result.cache?.allocationFailures ?? 0,
    ttftJainFairness: inverseTtft.length ? inverseSum ** 2 / (inverseTtft.length * inverseTtft.reduce((sum, value) => sum + value ** 2, 0)) : null,
    ttftSpread: observedTtfts.length ? Math.max(...observedTtfts) - Math.min(...observedTtfts) : null,
  };
}

export function slotUtilization(requests: RequestResult[], slots: number, makespan: number): number {
  if (!slots || !makespan) return 0;
  const occupiedSlotTicks = requests.reduce((sum, r) => {
    if (r.admittedAt === undefined) return sum;
    return sum + Math.max(0, ((r.completedAt ?? r.rejectedAt) ?? makespan) - r.admittedAt);
  }, 0);
  return occupiedSlotTicks / (slots * makespan);
}
