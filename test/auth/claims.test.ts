import { describe, expect, it } from 'vitest';

import { agentClearance, mapClearance, topLevel, zitadel } from '../../src/auth/claims';

const mapping = {
  claim: 'roles',
  levels: { alpha: 2, beta: 4 },
  perms: { alpha: ['page:classify'], writer: ['page:write'] },
};

describe('mapClearance', () => {
  it('accepts a string claim value', () => {
    expect(mapClearance({ roles: 'alpha' }, mapping)).toEqual({ clearance: 2, perms: ['page:classify'] });
  });

  it('accepts an array claim value', () => {
    expect(mapClearance({ roles: ['alpha', 'writer'] }, mapping)).toEqual({
      clearance: 2,
      perms: ['page:classify', 'page:write'],
    });
  });

  it('accepts an object claim value (Zitadel roles: keys are the roles)', () => {
    const claims = { roles: { beta: { 'org-1': 'example.com' }, writer: { 'org-2': 'other.test' } } };
    expect(mapClearance(claims, mapping)).toEqual({ clearance: 4, perms: ['page:write'] });
  });

  it('takes the highest level and never the lowest', () => {
    expect(mapClearance({ roles: ['beta', 'alpha'] }, mapping).clearance).toBe(4);
  });

  it('means level 1 and no perms when nothing matches', () => {
    expect(mapClearance({ roles: ['nobody'] }, mapping)).toEqual({ clearance: 1, perms: [] });
    expect(mapClearance({}, mapping)).toEqual({ clearance: 1, perms: [] });
    expect(mapClearance({ roles: null }, mapping)).toEqual({ clearance: 1, perms: [] });
  });
});

describe('agent clearance cap', () => {
  it('is one level below the mapping top', () => {
    expect(topLevel(mapping)).toBe(4);
    expect(agentClearance(4, mapping)).toBe(3);
    expect(agentClearance(2, mapping)).toBe(2);
    expect(agentClearance(1, mapping)).toBe(1);
  });

  it('is level 1 for an install with one or two levels', () => {
    const small = { claim: 'roles', levels: { a: 1, b: 2 }, perms: {} };
    expect(agentClearance(2, small)).toBe(1);
    expect(agentClearance(1, small)).toBe(1);
  });
});

describe('zitadel preset', () => {
  it('maps the project role claim to the Strata levels and perms', () => {
    const preset = zitadel({ projectId: '403105454340702543' });
    expect(preset.claim).toBe('urn:zitadel:iam:org:project:roles');
    expect(preset.levels).toMatchObject({
      'strata:clearance:internal': 2,
      'strata:clearance:confidential': 3,
      'strata:clearance:restricted': 4,
    });
    expect(preset.perms['strata:page:write']).toEqual(['page:write']);
    expect(preset.scopes).toContain('urn:zitadel:iam:org:project:id:403105454340702543:aud');
    expect(preset.scopes).toEqual(expect.arrayContaining(['openid', 'profile', 'email', 'offline_access']));
  });

  it('maps a real role object to clearance and perms', () => {
    const preset = zitadel({ projectId: '1' });
    const claims = {
      'urn:zitadel:iam:org:project:roles': {
        'strata:clearance:restricted': { '1': 'example.com' },
        'strata:page:write': { '1': 'example.com' },
      },
    };
    expect(mapClearance(claims, preset)).toEqual({ clearance: 4, perms: ['page:write'] });
  });
});
