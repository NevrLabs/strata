/**
 * The one claim mapping (design §5). A single claim carries role names; each
 * role maps to a clearance level and/or permissions. The claim value may be a
 * string, an array of strings, or an object whose keys are the role names
 * (Zitadel's role claim is that object shape). No second mapping engine.
 */

export interface ClaimMapping {
  claim: string;
  levels: Readonly<Record<string, number>>;
  perms: Readonly<Record<string, readonly string[]>>;
}

export interface Clearance {
  clearance: number;
  perms: readonly string[];
}

/** A preset is a mapping plus the scopes its claim needs. */
export interface IdpPreset extends ClaimMapping {
  scopes: readonly string[];
}

/** Highest level any value of the claim grants; no match means level 1. */
export function mapClearance(claims: Record<string, unknown>, mapping: ClaimMapping): Clearance {
  const raw = claims[mapping.claim];
  const values =
    typeof raw === 'string'
      ? [raw]
      : Array.isArray(raw)
        ? raw.filter((value): value is string => typeof value === 'string')
        : raw !== null && typeof raw === 'object'
          ? Object.keys(raw)
          : [];

  let clearance = 1;
  const perms = new Set<string>();
  for (const value of values) {
    const level = mapping.levels[value];
    if (typeof level === 'number' && level > clearance) clearance = level;
    for (const perm of mapping.perms[value] ?? []) perms.add(perm);
  }
  return { clearance, perms: [...perms] };
}

/** The install's top level, read from the mapping that defines the levels. */
export function topLevel(mapping: ClaimMapping): number {
  return Math.max(1, ...Object.values(mapping.levels));
}

/**
 * An agent sees at most one level below the top (design §5). Derived from the
 * mapping's own levels, so it is a constant per install, never per request.
 */
export function agentClearance(clearance: number, mapping: ClaimMapping): number {
  const top = topLevel(mapping);
  return Math.min(clearance, top > 2 ? top - 1 : 1);
}

/** Zitadel: roles arrive in `urn:zitadel:iam:org:project:roles`. */
export function zitadel({ projectId }: { projectId: string }): IdpPreset {
  return {
    claim: 'urn:zitadel:iam:org:project:roles',
    levels: {
      'strata:clearance:internal': 2,
      'strata:clearance:confidential': 3,
      'strata:clearance:restricted': 4,
    },
    perms: {
      'strata:page:write': ['page:write'],
      'strata:page:classify': ['page:classify'],
      'strata:space:manage': ['space:manage'],
    },
    scopes: [
      'openid',
      'profile',
      'email',
      'offline_access',
      ...(projectId ? [`urn:zitadel:iam:org:project:id:${projectId}:aud`] : []),
    ],
  };
}
