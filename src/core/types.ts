export type SchedulingPolicy = 'static' | 'continuous';
export type CacheMode = 'reservation' | 'paged' | 'contiguous';
export type TokenOrder = 'fcfs' | 'round_robin';
export type RequestState = 'waiting' | 'prefill' | 'decode' | 'completed' | 'rejected';
export type EventType = 'arrived' | 'admitted' | 'prefill_progress' | 'token_emitted' | 'completed' | 'rejected' | 'deferred' | 'block_allocated' | 'block_occupancy' | 'block_released' | 'cache_oom';

export interface RequestSpec {
  id: string;
  arrivalTime: number;
  promptTokens: number;
  outputTokens: number;
}

export interface SimulationConfig {
  policy: SchedulingPolicy;
  maxActiveRequests: number;
  tokenBudgetPerTick: number;
  kvCapacityTokens: number;
  cacheMode?: CacheMode;
  kvBlockSize?: number;
  prefillChunkSize?: number;
  tokenOrder?: TokenOrder;
  maxTicks?: number;
}

export interface SimulationEvent {
  sequence: number;
  time: number;
  type: EventType;
  requestId: string;
  details?: Record<string, number | string>;
}

export interface RequestResult {
  request: RequestSpec;
  state: RequestState;
  admittedAt?: number;
  firstTokenAt?: number;
  completedAt?: number;
  rejectedAt?: number;
  emittedTokens: number;
  promptProcessed: number;
  reservedKvTokens: number;
  blockTable?: number[];
  rejectionReason?: string;
}

export interface CacheSummary {
  mode: CacheMode;
  blockSize: number;
  totalBlocks: number;
  usableCapacityTokens: number;
  peakAllocatedBlocks: number;
  peakTokenOccupancy: number;
  peakInternalFragmentationTokens: number;
  allocationFailures: number;
}

export interface SimulationResult {
  config: SimulationConfig;
  requests: RequestResult[];
  events: SimulationEvent[];
  makespan: number;
  totalPromptTokens: number;
  totalOutputTokens: number;
  cache?: CacheSummary;
}

export interface SimulationMetrics {
  completedRequests: number;
  rejectedRequests: number;
  totalPromptTokens: number;
  totalOutputTokens: number;
  makespan: number;
  meanTtft: number | null;
  meanTpot: number | null;
  meanEndToEndLatency: number | null;
  outputTokensPerTick: number;
  slotUtilization: number;
  peakKvBlockUtilization: number | null;
  peakKvTokenUtilization: number | null;
  peakInternalFragmentationTokens: number | null;
  cacheAllocationFailures: number;
  ttftJainFairness: number | null;
  ttftSpread: number | null;
}
