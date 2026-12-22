/**
 * The one claim mapping (design §5). A single claim carries role names; each
 * role maps to a clearance level and/or permissions. The claim value may be a
 * string, an array of strings, or an object whose keys are the role names
 * (Zitadel's role claim is that object shape). No second mapping engine.
 *
 * The install's ladder (`strata({ levels })`) is the only top: a mapping that
 * names a higher level is clamped to it (R-P5A M3).
 */
import { TOP_LEVEL } from '../levels';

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
  return { clearance: Math.min(clearance, TOP_LEVEL), perms: [...perms] };
}

/**
 * What the header shows for a signed-in reader: the ID token's `name`, else its
 * `preferred_username`, else nothing (the caller falls back to the subject).
 */
export function displayName(claims: Record<string, unknown>): string | null {
  for (const key of ['name', 'preferred_username']) {
    const value = claims[key];
    if (typeof value === 'string' && value.trim()) return value.trim().slice(0, 120);
  }
  return null;
}

/**
 * An agent sees at most one level below the install's top (design §5): a
 * constant per install, never per request.
 */
export function agentClearance(clearance: number): number {
  return Math.min(clearance, TOP_LEVEL > 2 ? TOP_LEVEL - 1 : 1);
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
      // L5: the control plane's operator roles (their powers are cut to the
      // operator row's by D5: a role without a row is not an operator).
      'strata:site:create': ['site:create'],
      'strata:site:admin': ['site:admin'],
      'strata:build:run': ['build:run'],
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
