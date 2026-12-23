/* Rule 9 of scripts/guards.mjs, as a pure function so its own proof can be a test
 * (test/scripts/rule9.test.ts): the rule takes the files as text and returns its
 * failures; the guard script reads the files and reports them. */
/* 9. The smoke's issuer is local (#79): the smoke never reads the live issuer from
 * wrangler.jsonc, every bindings file the smoke or the step's proofs write names a
 * loopback issuer beside the session secret, and the smoke step starts the fake IdP
 * beside the preview. A smoke that can go red for a reason outside the repository is
 * not a gate on the code. */
export function rule9({ smoke, ci, wrangler, idpExists }) {
  const failures = [];
  // Only active lines are a write or a start: a `#` line is a comment in shell and
  // in YAML alike, so a commented-out copy of the right line proves nothing.
  const active = (text) => text.split('\n').filter((line) => !/^\s*#/.test(line)).join('\n');
  const smokeActive = active(smoke);
  const ciActive = active(ci);
  if (/OIDC_ISSUER[^\n]*wrangler\.jsonc|wrangler\.jsonc[^\n]*OIDC_ISSUER/.test(smokeActive)) {
    failures.push('smoke: scripts/smoke.sh reads OIDC_ISSUER from wrangler.jsonc — the live issuer; it must name the loopback fake');
  }
  // The issuer is required in the write itself: a later `grep` of the file is a read, not a write.
  if (!new RegExp(String.raw`SESSION_SECRET=smoke-session-secret-0123456789abcdef\\nOIDC_ISSUER=\\?"http://127\.0\.0\.1:\d+\\?"\\n' > "\$THROWAWAY"`).test(smokeActive)) {
    failures.push('smoke: scripts/smoke.sh writes no loopback OIDC_ISSUER beside the session secret in its throwaway write');
  }
  // Every active line that carries the secret carries the loopback issuer (the
  // step's checksum line does too, so it costs nothing), whatever its redirect
  // style; and at least one such line is a real write of the bindings file —
  // `successor=$(printf … | sha256sum)` computes a checksum, it writes nothing.
  const secretLines = ciActive.split('\n').filter((line) => line.includes('SESSION_SECRET=smoke-session-secret-0123456789abcdef'));
  if (
    secretLines.length === 0 ||
    secretLines.some((line) => !/SESSION_SECRET=smoke-session-secret-0123456789abcdef\\nOIDC_ISSUER=\\?"http:\/\/127\.0\.0\.1:\d+\\?"\\n/.test(line)) ||
    !secretLines.some((line) => />\s*"[^"]*\.dev\.vars(\.next)?"/.test(line))
  ) {
    failures.push('smoke: a bindings file the smoke step writes names no loopback OIDC_ISSUER beside the session secret, or no active write of the bindings file remains');
  }
  // A start is a command line, not a mention: a commented-out start is no start.
  if (!/^\s*node scripts\/smoke-idp\.mjs /m.test(ciActive)) {
    failures.push('smoke: the smoke step does not start scripts/smoke-idp.mjs beside the preview');
  }
  // The live issuer is refused wherever it appears — a new writer, an appended line,
  // another secret — compared by host and without case, so a trailing dot or upper
  // case cannot slip past.
  const live = wrangler.match(/"OIDC_ISSUER":\s*"([^"]+)"/)?.[1];
  let liveHost = '';
  try { liveHost = live ? new URL(live).hostname.toLowerCase() : ''; } catch { liveHost = ''; }
  if (liveHost && (smoke.toLowerCase().includes(liveHost) || ci.toLowerCase().includes(liveHost))) {
    failures.push(`smoke: the live issuer ${live} is named in scripts/smoke.sh or the smoke step; only the loopback fake may be`);
  }
  if (!idpExists) {
    failures.push('smoke: scripts/smoke-idp.mjs is missing');
  }
  return failures;
}
