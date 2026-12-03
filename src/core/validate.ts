import type { RequestSpec, SimulationConfig } from './types';

export function validateInputs(requests: RequestSpec[], config: SimulationConfig): void {
  const positive = (value: number) => Number.isInteger(value) && value > 0;
  if (!positive(config.maxActiveRequests)) throw new Error('maxActiveRequests must be a positive integer.');
  if (!positive(config.tokenBudgetPerTick)) throw new Error('tokenBudgetPerTick must be a positive integer.');
  if (!positive(config.kvCapacityTokens)) throw new Error('kvCapacityTokens must be a positive integer.');
  if (config.cacheMode !== undefined && !['reservation', 'paged', 'contiguous'].includes(config.cacheMode)) throw new Error('cacheMode must be reservation, paged, or contiguous.');
  if (config.tokenOrder !== undefined && !['fcfs', 'round_robin'].includes(config.tokenOrder)) throw new Error('tokenOrder must be fcfs or round_robin.');
  if (config.prefillChunkSize !== undefined && !positive(config.prefillChunkSize)) throw new Error('prefillChunkSize must be a positive integer when provided.');
  if (config.cacheMode === 'paged' || config.cacheMode === 'contiguous') {
    if (!positive(config.kvBlockSize ?? 0)) throw new Error('kvBlockSize must be a positive integer when using a block-based cache mode.');
    if (config.kvCapacityTokens < (config.kvBlockSize ?? 1)) throw new Error('KV capacity must hold at least one physical block.');
  }
  if (config.maxTicks !== undefined && !positive(config.maxTicks)) throw new Error('maxTicks must be a positive integer.');
  const ids = new Set<string>();
  for (const request of requests) {
    if (!request.id.trim()) throw new Error('Request IDs must not be empty.');
    if (ids.has(request.id)) throw new Error(`Duplicate request ID: ${request.id}`);
    ids.add(request.id);
    for (const [field, value] of Object.entries({ arrivalTime: request.arrivalTime, promptTokens: request.promptTokens, outputTokens: request.outputTokens })) {
      if (!Number.isInteger(value) || value < 0) throw new Error(`${field} for ${request.id} must be a non-negative integer.`);
    }
    if (request.promptTokens + request.outputTokens === 0) throw new Error(`${request.id} must contain at least one prompt or output token.`);
  }
}
