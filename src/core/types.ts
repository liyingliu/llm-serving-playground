export type SchedulingPolicy = 'static' | 'continuous';
export type RequestState = 'waiting' | 'prefill' | 'decode' | 'completed' | 'rejected';
export type EventType = 'arrived' | 'admitted' | 'prefill_progress' | 'token_emitted' | 'completed' | 'rejected' | 'deferred';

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
  emittedTokens: number;
  promptProcessed: number;
  reservedKvTokens: number;
  rejectionReason?: string;
}

export interface SimulationResult {
  config: SimulationConfig;
  requests: RequestResult[];
  events: SimulationEvent[];
  makespan: number;
  totalPromptTokens: number;
  totalOutputTokens: number;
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
}
