import type { CacheMode, CacheSummary, SimulationEvent } from '../core/types';

interface PhysicalBlock {
  id: number;
  allocatedTo?: string;
  tokenCount: number;
}

type Emit = (time: number, type: SimulationEvent['type'], requestId: string, details?: SimulationEvent['details']) => void;

/** Fixed-size KV block pool used by the V0.2 paged and contiguous models. */
export class KvBlockAllocator {
  readonly blockSize: number;
  readonly totalBlocks: number;
  readonly usableCapacityTokens: number;
  private readonly blocks: PhysicalBlock[];
  private readonly tables = new Map<string, number[]>();
  private peakAllocatedBlocks = 0;
  private peakTokenOccupancy = 0;
  private peakInternalFragmentationTokens = 0;
  private allocationFailures = 0;

  constructor(capacityTokens: number, blockSize: number, private readonly emit: Emit) {
    this.blockSize = blockSize;
    this.totalBlocks = Math.floor(capacityTokens / blockSize);
    this.usableCapacityTokens = this.totalBlocks * blockSize;
    this.blocks = Array.from({ length: this.totalBlocks }, (_, id) => ({ id, tokenCount: 0 }));
  }

  get freeBlocks(): number {
    return this.blocks.filter((block) => block.allocatedTo === undefined).length;
  }

  get allocatedBlocks(): number {
    return this.totalBlocks - this.freeBlocks;
  }

  get tokenOccupancy(): number {
    return this.blocks.reduce((sum, block) => sum + block.tokenCount, 0);
  }

  get internalFragmentationTokens(): number {
    return this.blocks.reduce((sum, block) => sum + (block.allocatedTo !== undefined && block.tokenCount > 0 && block.tokenCount < this.blockSize ? this.blockSize - block.tokenCount : 0), 0);
  }

  hasContiguousRun(count: number): boolean {
    if (count === 0) return true;
    let run = 0;
    for (const block of this.blocks) {
      run = block.allocatedTo === undefined ? run + 1 : 0;
      if (run >= count) return true;
    }
    return false;
  }

  canAdmit(mode: CacheMode, initialBlocks: number): boolean {
    return mode === 'contiguous' ? this.hasContiguousRun(initialBlocks) : this.freeBlocks >= initialBlocks;
  }

  allocateRequest(requestId: string, mode: CacheMode, initialBlocks: number, time: number): boolean {
    if (this.tables.has(requestId)) throw new Error(`Request ${requestId} already has a block table.`);
    if (!this.canAdmit(mode, initialBlocks)) return false;
    const blockIds = mode === 'contiguous'
      ? this.findContiguousRun(initialBlocks)
      : this.blocks.filter((block) => block.allocatedTo === undefined).slice(0, initialBlocks).map((block) => block.id);
    this.tables.set(requestId, blockIds);
    blockIds.forEach((blockId, blockIndex) => this.allocateBlock(requestId, blockId, blockIndex, time));
    return true;
  }

  availableTokenCapacity(requestId: string, currentTokens: number, mode: CacheMode): number {
    const table = this.getTable(requestId);
    const allocatedHeadroom = Math.max(0, table.length * this.blockSize - currentTokens);
    return allocatedHeadroom + (mode === 'paged' ? this.freeBlocks * this.blockSize : 0);
  }

  ensureCapacity(requestId: string, tokenCount: number, mode: CacheMode, time: number): boolean {
    const table = this.getTable(requestId);
    const requiredBlocks = Math.ceil(tokenCount / this.blockSize);
    if (requiredBlocks <= table.length) return true;
    const missing = requiredBlocks - table.length;
    if (mode !== 'paged') return false;
    for (let index = 0; index < missing; index += 1) {
      const block = this.blocks.find((candidate) => candidate.allocatedTo === undefined);
      if (!block) {
        this.allocationFailures += 1;
        return false;
      }
      table.push(block.id);
      this.allocateBlock(requestId, block.id, table.length - 1, time);
    }
    return true;
  }

  setTokenCount(requestId: string, tokenCount: number, time: number): void {
    const table = this.getTable(requestId);
    table.forEach((blockId, blockIndex) => {
      const block = this.blocks[blockId];
      const nextCount = Math.min(this.blockSize, Math.max(0, tokenCount - blockIndex * this.blockSize));
      if (nextCount === block.tokenCount) return;
      block.tokenCount = nextCount;
      this.emit(time, 'block_occupancy', requestId, { blockId, blockIndex, tokenCount: nextCount });
    });
    this.updatePeaks();
  }

  releaseRequest(requestId: string, time: number): void {
    const table = this.tables.get(requestId);
    if (!table) return;
    for (const [blockIndex, blockId] of table.entries()) {
      const block = this.blocks[blockId];
      this.emit(time, 'block_released', requestId, { blockId, blockIndex, tokenCount: block.tokenCount });
      block.allocatedTo = undefined;
      block.tokenCount = 0;
    }
    this.tables.delete(requestId);
  }

  getTable(requestId: string): number[] {
    const table = this.tables.get(requestId);
    if (!table) throw new Error(`Request ${requestId} has no block table.`);
    return table;
  }

  summary(mode: CacheMode): CacheSummary {
    return {
      mode,
      blockSize: this.blockSize,
      totalBlocks: this.totalBlocks,
      usableCapacityTokens: this.usableCapacityTokens,
      peakAllocatedBlocks: this.peakAllocatedBlocks,
      peakTokenOccupancy: this.peakTokenOccupancy,
      peakInternalFragmentationTokens: this.peakInternalFragmentationTokens,
      allocationFailures: this.allocationFailures,
    };
  }

  private findContiguousRun(count: number): number[] {
    if (count === 0) return [];
    let runStart = 0;
    let runLength = 0;
    for (const block of this.blocks) {
      if (block.allocatedTo === undefined) {
        if (runLength === 0) runStart = block.id;
        runLength += 1;
        if (runLength >= count) return Array.from({ length: count }, (_, index) => runStart + index);
      } else {
        runLength = 0;
      }
    }
    return [];
  }

  private allocateBlock(requestId: string, blockId: number, blockIndex: number, time: number): void {
    const block = this.blocks[blockId];
    if (block.allocatedTo !== undefined) throw new Error(`Physical block ${blockId} is already allocated.`);
    block.allocatedTo = requestId;
    block.tokenCount = 0;
    this.emit(time, 'block_allocated', requestId, { blockId, blockIndex, blockSize: this.blockSize });
    this.updatePeaks();
  }

  private updatePeaks(): void {
    this.peakAllocatedBlocks = Math.max(this.peakAllocatedBlocks, this.allocatedBlocks);
    this.peakTokenOccupancy = Math.max(this.peakTokenOccupancy, this.tokenOccupancy);
    this.peakInternalFragmentationTokens = Math.max(this.peakInternalFragmentationTokens, this.internalFragmentationTokens);
  }
}
