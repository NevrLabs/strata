import { describe, expect, it } from 'vitest';

import { agentClearance, displayName, mapClearance, zitadel } from '../../src/auth/claims';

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
  // The test install runs the default four-level ladder (vitest.config.ts).
  it('is one level below the install top', () => {
    expect(agentClearance(4)).toBe(3);
    expect(agentClearance(2)).toBe(2);
    expect(agentClearance(1)).toBe(1);
  });

  it('clamps a mapping that names a level above the install top (R-P5A M3)', () => {
    const wide = { claim: 'roles', levels: { top: 9 }, perms: {} };
    expect(mapClearance({ roles: ['top'] }, wide).clearance).toBe(4);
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

describe('display name', () => {
  it('takes the ID token name, else the username, trimmed and bounded', () => {
    expect(displayName({ sub: '1', name: '  Ada Lovelace  ' })).toBe('Ada Lovelace');
    expect(displayName({ sub: '1', name: '   ', preferred_username: 'ada' })).toBe('ada');
    expect(displayName({ name: 'x'.repeat(400) })).toHaveLength(120);
  });

  it('is nothing without either claim, so the header falls back to the subject', () => {
    expect(displayName({ sub: '244915600758101747' })).toBeNull();
    expect(displayName({ name: 42, preferred_username: ['ada'] })).toBeNull();
  });
});
