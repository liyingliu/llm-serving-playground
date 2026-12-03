import { describe, expect, it } from 'vitest';
import { KvBlockAllocator } from '../src/cache/blockAllocator';

const quiet = () => undefined;

describe('physical KV block allocator', () => {
  it('counts exact block boundaries and tail fragmentation', () => {
    const allocator = new KvBlockAllocator(10, 4, quiet);
    expect(allocator.totalBlocks).toBe(2);
    expect(allocator.usableCapacityTokens).toBe(8);
    expect(allocator.allocateRequest('a', 'paged', 1, 0)).toBe(true);
    allocator.setTokenCount('a', 4, 1);
    expect(allocator.getTable('a')).toEqual([0]);
    expect(allocator.internalFragmentationTokens).toBe(0);
    expect(allocator.ensureCapacity('a', 5, 'paged', 1)).toBe(true);
    allocator.setTokenCount('a', 5, 2);
    expect(allocator.internalFragmentationTokens).toBe(3);
  });

  it('allows paged allocation across holes where a contiguous run cannot fit', () => {
    const allocator = new KvBlockAllocator(16, 4, quiet);
    for (const id of ['a', 'b', 'c', 'd']) expect(allocator.allocateRequest(id, 'paged', 1, 0)).toBe(true);
    allocator.releaseRequest('b', 1);
    allocator.releaseRequest('d', 1);
    expect(allocator.canAdmit('contiguous', 2)).toBe(false);
    expect(allocator.canAdmit('paged', 2)).toBe(true);
    expect(allocator.allocateRequest('e', 'paged', 2, 2)).toBe(true);
    expect(allocator.getTable('e')).toEqual([1, 3]);
  });
});
