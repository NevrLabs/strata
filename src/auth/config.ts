import { zitadel, type ClaimMapping } from './claims';

/** The Worker env this module reads. Secrets are optional so bearer checks work without them. */
export interface AuthEnv {
  DB: D1Database;
  OIDC_ISSUER?: string;
  OIDC_CLIENT_ID?: string;
  OIDC_CLIENT_SECRET?: string;
  OIDC_PROJECT_ID?: string;
  /** Comma-separated client ids whose access tokens may act as agents. Empty: no agents. */
  OIDC_AGENT_CLIENT_IDS?: string;
  /** Audience agent tokens must carry. Defaults to OIDC_PROJECT_ID (Zitadel's project audience). */
  OIDC_AGENT_AUDIENCE?: string;
  SESSION_SECRET?: string;
}

export interface AuthConfig {
  issuer: string;
  clientId: string;
  clientSecret: string;
  sessionSecret: string;
  scopes: string;
  mapping: ClaimMapping;
  /** Empty when agents are not configured: every bearer token is rejected. */
  agentClientIds: readonly string[];
  agentAudience: string;
}

/** AES-GCM key material comes from this secret; anything shorter is a misdeploy. */
export const MIN_SESSION_SECRET_LENGTH = 32;

/** Null means sign-in is not configured (dev, or a misdeploy: fail closed). */
export function authConfig(env: AuthEnv): AuthConfig | null {
  const issuer = env.OIDC_ISSUER?.replace(/\/+$/, '');
  const clientId = env.OIDC_CLIENT_ID;
  const sessionSecret = env.SESSION_SECRET;
  if (!issuer || !clientId || !sessionSecret || sessionSecret.length < MIN_SESSION_SECRET_LENGTH) return null;

  const preset = zitadel({ projectId: env.OIDC_PROJECT_ID ?? '' });
  const agentClientIds = (env.OIDC_AGENT_CLIENT_IDS ?? '')
    .split(',')
    .map((id) => id.trim())
    // The wiki's own client is never an agent: its ID tokens must not work as bearers.
    .filter((id) => id !== '' && id !== clientId);
  return {
    issuer,
    clientId,
    clientSecret: env.OIDC_CLIENT_SECRET ?? '',
    sessionSecret,
    scopes: preset.scopes.join(' '),
    mapping: preset,
    agentClientIds,
    agentAudience: env.OIDC_AGENT_AUDIENCE ?? env.OIDC_PROJECT_ID ?? '',
  };
}
