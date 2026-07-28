import { createRequire } from 'node:module';
import { describe, expect, it } from 'vitest';

const require = createRequire(import.meta.url);
const braceExpansion = require('brace-expansion') as {
  (pattern: string, options?: { max?: number; maxLength?: number }): string[];
  expand: (pattern: string, options?: { max?: number; maxLength?: number }) => string[];
};

describe('patched brace expansion compatibility', () => {
  it('supports both legacy callable and modern named-export consumers', () => {
    expect(braceExpansion('file-{a,b}.txt')).toEqual(['file-a.txt', 'file-b.txt']);
    expect(braceExpansion.expand('item-{1..3}')).toEqual(['item-1', 'item-2', 'item-3']);
  });

  it('enforces an expansion limit instead of allowing unbounded allocation', () => {
    expect(braceExpansion('{1..1000}', { max: 25 })).toHaveLength(25);
    expect(braceExpansion('{1..100005}')).toHaveLength(100_000);
  });
});
