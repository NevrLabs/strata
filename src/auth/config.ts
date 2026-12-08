import { zitadel, type ClaimMapping } from './claims';

/** The Worker env this module reads. Secrets are optional so bearer checks work without them. */
export interface AuthEnv {
  DB: D1Database;
  OIDC_ISSUER?: string;
  OIDC_CLIENT_ID?: string;
  OIDC_CLIENT_SECRET?: string;
  OIDC_PROJECT_ID?: string;
  SESSION_SECRET?: string;
}

export interface AuthConfig {
  issuer: string;
  clientId: string;
  clientSecret: string;
  sessionSecret: string;
  scopes: string;
  mapping: ClaimMapping;
}

/** Null means sign-in is not configured (dev, or a misdeploy: fail closed). */
export function authConfig(env: AuthEnv): AuthConfig | null {
  const issuer = env.OIDC_ISSUER?.replace(/\/+$/, '');
  const clientId = env.OIDC_CLIENT_ID;
  const sessionSecret = env.SESSION_SECRET;
  if (!issuer || !clientId || !sessionSecret) return null;

  const preset = zitadel({ projectId: env.OIDC_PROJECT_ID ?? '' });
  return {
    issuer,
    clientId,
    clientSecret: env.OIDC_CLIENT_SECRET ?? '',
    sessionSecret,
    scopes: preset.scopes.join(' '),
    mapping: preset,
  };
}
