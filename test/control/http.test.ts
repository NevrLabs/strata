/**
 * R2 fix round 1 (CodeRabbit, `src/control/http.ts`) — `parseId`: one spelling
 * per object id, and an id `Number` cannot represent exactly is a miss, never
 * another object's id (2^53 + 1 rounds to 2^53).
 */
import { describe, expect, it } from 'vitest';

import { parseId } from '../../src/control/http';

describe('parseId', () => {
  it('accepts a safe positive integer and refuses anything else', () => {
    expect(parseId('1')).toBe(1);
    expect(parseId('9007199254740991')).toBe(9007199254740991);
    expect(parseId('0')).toBeNull();
    expect(parseId('01')).toBeNull();
    expect(parseId('12a')).toBeNull();
    // 10^15 is 16 digits and a safe integer: the spelling rule admits it.
    expect(parseId('1000000000000000')).toBe(1000000000000000);
  });

  it('refuses an id Number cannot represent exactly', () => {
    expect(Number('9007199254740993')).toBe(9007199254740992);
    expect(parseId('9007199254740993')).toBeNull();
  });
});
