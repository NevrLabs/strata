import { describe, expect, it } from 'vitest';

import { importPages } from '../../src/store/import';
import { ladderFits, levelsFit } from '../../src/store/levels';
import { setRevisionLevel } from '../archive';
import { operator, TOP } from './fixtures';

describe('G1: the stored ladder fits the install', () => {
  it('passes when every stored revision is on this ladder', async () => {
    await importPages(operator(), [{ path: '/ladder', title: 'Ladder', level: 1, body_md: 'x' }]);

    expect(await levelsFit()).toBe(true);
    expect(ladderFits(TOP)).toBe(true);
  });

  it('fails closed when a stored revision is above the top level', async () => {
    await importPages(operator(), [{ path: '/ladder-too-long', title: 'Ladder', level: 1, body_md: 'x' }]);
    await setRevisionLevel('/ladder-too-long', TOP + 1);

    expect(await levelsFit()).toBe(false);
    expect(ladderFits(null)).toBe(true);
  });
});
