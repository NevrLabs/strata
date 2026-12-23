/* Rule 9 of scripts/guards.mjs, as a pure function so its own proof can be a test
 * (test/scripts/rule9.test.ts): the rule takes the files as text and returns its
 * failures; the guard script reads the files and reports them. */
/* 9. The smoke's issuer is local (#79): the smoke never reads the live issuer from
 * wrangler.jsonc, every bindings file the smoke or the step's proofs write names a
 * loopback issuer beside the session secret, and the smoke step starts the fake IdP
 * beside the preview. A smoke that can go red for a reason outside the repository is
 * not a gate on the code. */
export function rule9({ smoke, ci, wrangler: _wrangler, idpExists }) {
  const failures = [];
  if (/OIDC_ISSUER[^\n]*wrangler\.jsonc|wrangler\.jsonc[^\n]*OIDC_ISSUER/.test(smoke)) {
    failures.push('smoke: scripts/smoke.sh reads OIDC_ISSUER from wrangler.jsonc — the live issuer; it must name the loopback fake');
  }
  if (!/OIDC_ISSUER=\\?"http:\/\/127\.0\.0\.1:\d+\\?"/.test(smoke)) {
    failures.push('smoke: scripts/smoke.sh writes no loopback OIDC_ISSUER into its throwaway bindings');
  }
  const bindingsWritten = ci.split('SESSION_SECRET=smoke-session-secret-0123456789abcdef\\n').slice(1);
  if (bindingsWritten.length === 0 || bindingsWritten.some((after) => !/^OIDC_ISSUER=\\?"http:\/\/127\.0\.0\.1:\d+\\?"\\n/.test(after))) {
    failures.push('smoke: a bindings file the smoke step writes names no loopback OIDC_ISSUER beside the session secret');
  }
  if (!ci.includes('scripts/smoke-idp.mjs')) {
    failures.push('smoke: the smoke step does not start scripts/smoke-idp.mjs, the fake IdP the smoke logs in against');
  }
  if (!idpExists) {
    failures.push('smoke: scripts/smoke-idp.mjs is missing');
  }
  return failures;
}
