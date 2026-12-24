/**
 * H1 — guard rule 9 (#79) as a test: the smoke never reaches the live issuer.
 *
 * The rule is a pure function over the files as text (scripts/guards/rule9.mjs);
 * the guard script reports what it returns. The repository as it is must pass,
 * and each broken copy below — the ones the reviews of #83 tried — must fail it:
 * a later `grep` line is not a write, a commented-out start is not a start, and
 * the live issuer is refused wherever it appears, not only where it is read.
 * The test pool bundles the tests and runs them from `/bundle`, so the files are
 * inlined with Vite's `?raw`.
 */
import { describe, expect, it } from 'vitest';

import { rule9 } from '../../scripts/guards/rule9.mjs';
import ci from '../../.github/workflows/ci.yml?raw';
import smoke from '../../scripts/smoke.sh?raw';
import wrangler from '../../wrangler.jsonc?raw';

const files = { smoke, ci, wrangler, idpExists: true };
const live = wrangler.match(/"OIDC_ISSUER"\s*:\s*"([^"]+)"/)?.[1] ?? '';

/** The smoke's one bindings write, as the shell source spells it. */
const write = String.raw`\nOIDC_ISSUER="http://127.0.0.1:4603"\n' > "$THROWAWAY"`;
const writeWithoutIssuer = String.raw`\n' > "$THROWAWAY"`;

describe("guard rule 9 — the smoke's issuer is local (#79)", () => {
  it('names the live issuer from wrangler.jsonc (the fixture is honest)', () => {
    expect(live).toMatch(/^https:\/\//);
  });

  it('passes the repository as it is', () => {
    expect(rule9(files)).toEqual([]);
  });

  it('fails a smoke whose throwaway write carries no issuer — a later grep line is not a write', () => {
    const broken = smoke.replace(write, writeWithoutIssuer);
    expect(broken).not.toBe(smoke);
    expect(rule9({ ...files, smoke: broken }).length).toBeGreaterThan(0);
  });

  it('fails a step whose fake IdP start is commented out', () => {
    const broken = ci.replace(/^(\s*)node scripts\/smoke-idp\.mjs /m, '$1# node scripts/smoke-idp.mjs ');
    expect(broken).not.toBe(ci);
    expect(rule9({ ...files, ci: broken }).length).toBeGreaterThan(0);
  });

  it('fails a smoke whose throwaway write is commented out — a comment is not a write', () => {
    const broken = smoke.replace(/^(\s*)(if ! \(set -o noclobber; printf )/m, '$1# $2');
    expect(broken).not.toBe(smoke);
    expect(rule9({ ...files, smoke: broken }).length).toBeGreaterThan(0);
  });

  it('fails a step whose bindings writers are all commented out', () => {
    const broken = ci.replace(/^(\s*)(.*printf '# a rebuild emitted new bindings)/gm, '$1# $2');
    expect(broken).not.toBe(ci);
    expect(rule9({ ...files, ci: broken }).length).toBeGreaterThan(0);
  });

  it('fails a step whose replacement writer is commented out while the checksum line remains — a calculation is not a write', () => {
    const broken = ci.replace(/^(\s*)(printf '# a rebuild emitted new bindings)/m, '$1# $2');
    expect(broken).not.toBe(ci);
    expect(rule9({ ...files, ci: broken }).length).toBeGreaterThan(0);
  });

  it('fails a new bindings writer without the issuer whose path is unquoted', () => {
    const broken = `${ci}\n      printf '%s\\\\n' 'SESSION_SECRET=smoke-session-secret-0123456789abcdef\\nNEW=from-the-build\\n' > dist/server/.dev.vars.next\n`;
    expect(rule9({ ...files, ci: broken }).length).toBeGreaterThan(0);
  });

  it('fails a new bindings writer without the issuer that writes through tee', () => {
    const broken = `${ci}\n      printf '%s\\\\n' 'SESSION_SECRET=smoke-session-secret-0123456789abcdef\\nNEW=from-the-build\\n' | tee "$GITHUB_WORKSPACE/dist/server/.dev.vars.next"\n`;
    expect(rule9({ ...files, ci: broken }).length).toBeGreaterThan(0);
  });

  it('fails the live issuer written in upper case', () => {
    const broken = `${ci}\n      echo 'OIDC_ISSUER="${live.toUpperCase()}"'\n`;
    expect(rule9({ ...files, ci: broken }).length).toBeGreaterThan(0);
  });

  it('fails a new writer that carries the live issuer beside another secret', () => {
    const broken = `${ci}\n      printf 'SESSION_SECRET=another-secret\\nOIDC_ISSUER="${live}"' > "$THROWAWAY"\n`;
    expect(rule9({ ...files, ci: broken }).length).toBeGreaterThan(0);
  });

  it('fails a throwaway file that gains the live issuer after the write', () => {
    const broken = `${smoke}\nprintf 'OIDC_ISSUER="${live}"' >> "$THROWAWAY"\n`;
    expect(rule9({ ...files, smoke: broken }).length).toBeGreaterThan(0);
  });

  it('fails when the fake IdP is missing', () => {
    expect(rule9({ ...files, idpExists: false }).length).toBeGreaterThan(0);
  });

  // Round 5 (CodeRabbit 6482732750): the rule reads text, so each of its
  // anchors is checked on what the shell would run — every secret occurrence,
  // a redirect outside quotes and comments, the start in the writers' step,
  // and a live issuer it could actually read.

  it('fails a second bindings writer without the issuer on the line of a valid one — every occurrence is checked', () => {
    const broken = `${ci}\n      printf '%s\\\\n' 'SESSION_SECRET=smoke-session-secret-0123456789abcdef\\nOIDC_ISSUER=\\"http://127.0.0.1:4603\\"\\n' > "$THROWAWAY"; printf '%s\\\\n' 'SESSION_SECRET=smoke-session-secret-0123456789abcdef\\nNEW=from-the-build\\n' > "$GITHUB_WORKSPACE/dist/server/.dev.vars.next"\n`;
    expect(rule9({ ...files, ci: broken }).length).toBeGreaterThan(0);
  });

  it('fails a redirect-shaped comment that stands in for the writer — a comment is not a write', () => {
    const withoutWriter = ci.replace(/^(\s*)(printf '# a rebuild emitted new bindings)/m, '$1# $2');
    const broken = withoutWriter.replace(/^(\s*successor=\$\(printf [^\n]*)$/m, '$1 # > "$GITHUB_WORKSPACE/dist/server/.dev.vars.next"');
    expect(broken).not.toBe(withoutWriter);
    expect(rule9({ ...files, ci: broken }).length).toBeGreaterThan(0);
  });

  it('fails a redirect inside an echo string that stands in for the writer — quoted text is not a write', () => {
    const withoutWriter = ci.replace(/^(\s*)(printf '# a rebuild emitted new bindings)/m, '$1# $2');
    const broken = withoutWriter.replace(/^(\s*successor=\$\(printf [^\n]*)$/m, `$1; echo '> "$GITHUB_WORKSPACE/dist/server/.dev.vars.next"'`);
    expect(broken).not.toBe(withoutWriter);
    expect(rule9({ ...files, ci: broken }).length).toBeGreaterThan(0);
  });

  it('fails when the fake IdP starts in another step than the bindings writers', () => {
    const start = ci.match(/^\s*node scripts\/smoke-idp\.mjs .*$/m)?.[0] ?? '';
    expect(start).not.toBe('');
    const moved = ci.replace(`${start}\n`, '').replace(/^(\s*)- name: Smoke test the built Worker/m, `${start}\n$1- name: Smoke test the built Worker`);
    expect(moved).not.toBe(ci);
    expect(rule9({ ...files, ci: moved }).length).toBeGreaterThan(0);
  });

  it('fails a live issuer written in upper case when wrangler.jsonc spells the key with JSONC spacing', () => {
    const spaced = wrangler.replace('"OIDC_ISSUER":', '"OIDC_ISSUER" :');
    expect(spaced).not.toBe(wrangler);
    const broken = `${ci}\n      echo 'OIDC_ISSUER="${live.toUpperCase()}"'\n`;
    expect(rule9({ ...files, wrangler: spaced, ci: broken }).length).toBeGreaterThan(0);
  });

  it('fails a wrangler.jsonc whose issuer cannot be read — the comparison is never skipped', () => {
    expect(rule9({ ...files, wrangler: '{}\n' }).length).toBeGreaterThan(0);
  });

  // Round 6 (RV4): the comment and string readers as bash reads them, a stderr
  // redirect is not the write, and the equivalent write forms stay accepted.

  it('fails a redirect-shaped comment that begins after a semicolon — `;#` is a comment too', () => {
    const withoutWriter = ci.replace(/^(\s*)(printf '# a rebuild emitted new bindings)/m, '$1# $2');
    const broken = withoutWriter.replace(/^(\s*successor=\$\(printf [^\n]*)$/m, '$1;# > "$GITHUB_WORKSPACE/dist/server/.dev.vars.next"');
    expect(broken).not.toBe(withoutWriter);
    expect(rule9({ ...files, ci: broken }).length).toBeGreaterThan(0);
  });

  it('fails redirect-shaped text inside ANSI-C quoting — `$\'…\\\'…\'` is one string', () => {
    const withoutWriter = ci.replace(/^(\s*)(printf '# a rebuild emitted new bindings)/m, '$1# $2');
    // A function replacer: `$'` in a replacement string means "the text after the match".
    const broken = withoutWriter.replace(/^(\s*successor=\$\(printf [^\n]*)$/m, (line) => `${line}; echo $'it\\'s > "$GITHUB_WORKSPACE/dist/server/.dev.vars.next"'`);
    expect(broken).not.toBe(withoutWriter);
    expect(rule9({ ...files, ci: broken }).length).toBeGreaterThan(0);
  });

  it('fails a stderr redirect standing in for the writer — `2>` writes no bindings', () => {
    const withoutWriter = ci.replace(/^(\s*)(printf '# a rebuild emitted new bindings)/m, '$1# $2');
    const broken = withoutWriter.replace(/^(\s*successor=\$\(printf [^\n]*)$/m, '$1; true 2> "$GITHUB_WORKSPACE/dist/server/.dev.vars.next"');
    expect(broken).not.toBe(withoutWriter);
    expect(rule9({ ...files, ci: broken }).length).toBeGreaterThan(0);
  });

  it('accepts an issuer-carrying writer whose path is unquoted', () => {
    const withoutWriter = ci.replace(/^(\s*)(printf '# a rebuild emitted new bindings)/m, '$1# $2');
    const sole = withoutWriter.replace(/^(\s*successor=\$\(printf [^\n]*)$/m, `$1; printf 'SESSION_SECRET=smoke-session-secret-0123456789abcdef\\nOIDC_ISSUER="http://127.0.0.1:4603"\\n' > dist/server/.dev.vars.next`);
    expect(sole).not.toBe(withoutWriter);
    expect(rule9({ ...files, ci: sole })).toEqual([]);
  });

  it('accepts an issuer-carrying writer that writes through tee', () => {
    const withoutWriter = ci.replace(/^(\s*)(printf '# a rebuild emitted new bindings)/m, '$1# $2');
    const sole = withoutWriter.replace(/^(\s*successor=\$\(printf [^\n]*)$/m, `$1; printf 'SESSION_SECRET=smoke-session-secret-0123456789abcdef\\nOIDC_ISSUER="http://127.0.0.1:4603"\\n' | tee "$GITHUB_WORKSPACE/dist/server/.dev.vars.next" >/dev/null`);
    expect(sole).not.toBe(withoutWriter);
    expect(rule9({ ...files, ci: sole })).toEqual([]);
  });

  it('accepts the smoke write without a space before its target', () => {
    expect(rule9({ ...files, smoke: smoke.replace(write, write.replace('> "$THROWAWAY"', '>"$THROWAWAY"')) })).toEqual([]);
  });

  // Round 6 (CodeRabbit 6486751232): the payload's own line start, an unquoted
  // escape is a literal, and a one-line `- run:` step is a step.

  it('fails an issuer assignment commented out inside the payload — `\\n# OIDC_ISSUER=` is no issuer', () => {
    const broken = ci.replace(/\\nOIDC_ISSUER=\\?"http:\/\/127\.0\.0\.1:4603\\?"\\n/g, '\\n# OIDC_ISSUER="http://127.0.0.1:4603"\\n');
    expect(broken).not.toBe(ci);
    expect(rule9({ ...files, ci: broken }).length).toBeGreaterThan(0);
  });

  it('fails an escaped `>` standing in for the writer — `\\>` is a literal argument, not a redirect', () => {
    const withoutWriter = ci.replace(/^(\s*)(printf '# a rebuild emitted new bindings)/m, '$1# $2');
    const broken = withoutWriter.replace(/^(\s*successor=\$\(printf [^\n]*)$/m, '$1; echo x \\> "$GITHUB_WORKSPACE/dist/server/.dev.vars.next"');
    expect(broken).not.toBe(withoutWriter);
    expect(rule9({ ...files, ci: broken }).length).toBeGreaterThan(0);
  });

  it('accepts a one-line step that starts the fake IdP, writes the bindings and runs the smoke', () => {
    const start = ci.match(/^\s*node scripts\/smoke-idp\.mjs .*$/m)?.[0] ?? '';
    const smokeRun = ci.match(/^\s*.*bash scripts\/smoke\.sh .*$/m)?.[0] ?? '';
    expect(start).not.toBe('');
    expect(smokeRun).not.toBe('');
    const payload = `SESSION_SECRET=smoke-session-secret-0123456789abcdef\\nOIDC_ISSUER="http://127.0.0.1:4603"\\n`;
    const oneLine = `      - run: node scripts/smoke-idp.mjs 4603 > "$smoke_tmp/idp.log" 2>&1 & printf '${payload}' > "$GITHUB_WORKSPACE/dist/server/.dev.vars.next" & bash scripts/smoke.sh >> "$PROOF/one.log" 2>&1`;
    const moved = ci.replace(`${start}\n`, '').replace(smokeRun, () => oneLine);
    expect(moved).not.toBe(ci);
    expect(rule9({ ...files, ci: moved })).toEqual([]);
  });

  it('fails when the start and a bindings writer both sit in another step than the one that runs the smoke', () => {
    const start = ci.match(/^\s*node scripts\/smoke-idp\.mjs .*$/m)?.[0] ?? '';
    const writer = ci.match(/^\s*printf '# a rebuild emitted new bindings[^\n]*$/m)?.[0] ?? '';
    expect(writer).not.toBe('');
    const moved = ci.replace(`${start}\n`, '').replace(`${writer}\n`, '').replace(/^(\s*)- name: Smoke test the built Worker/m, () => `${start}\n${writer}\n      - name: Smoke test the built Worker`);
    expect(moved).not.toBe(ci);
    expect(rule9({ ...files, ci: moved }).length).toBeGreaterThan(0);
  });

  // Round 7 (CodeRabbit on `ffb7590`): the target ends where the shell token
  // does, a brace does not begin a comment, `1>` is stdout, `||` is not a
  // pipeline, and a step that only mentions the smoke command is not the smoke
  // step. The fixture writers spell the payload as the writers in ci.yml do:
  // printf's format expands `\n`, a `%s` argument does not.
  const withoutWriter = ci.replace(/^(\s*)(printf '# a rebuild emitted new bindings)/m, '$1# $2');
  const issuerWriter = `printf 'SESSION_SECRET=smoke-session-secret-0123456789abcdef\\nOIDC_ISSUER="http://127.0.0.1:4603"\\n'`;
  const secretOnlyWriter = `printf 'SESSION_SECRET=smoke-session-secret-0123456789abcdef\\nNEW=from-the-build\\n'`;
  const onChecksum = (extra: string) =>
    withoutWriter.replace(/^(\s*successor=\$\(printf [^\n]*)$/m, `$1; ${extra}`);

  it('fails a bare target that merely starts with the bindings name — `.dev.vars.next.backup` is another file', () => {
    const broken = onChecksum(`${issuerWriter} > dist/server/.dev.vars.next.backup`);
    expect(broken).not.toBe(withoutWriter);
    expect(rule9({ ...files, ci: broken }).length).toBeGreaterThan(0);
  });

  it('fails an issuer-free secret writer hidden behind a `{#` — a brace does not begin a comment', () => {
    const broken = ci.replace(/^(\s*successor=\$\(printf [^\n]*)$/m, `$1; echo diagnostic{# ; ${secretOnlyWriter} > "$GITHUB_WORKSPACE/dist/server/.dev.vars.next"`);
    expect(broken).not.toBe(ci);
    expect(rule9({ ...files, ci: broken }).length).toBeGreaterThan(0);
  });

  it('fails a writer hidden behind a `)#` — a closing parenthesis ends a word too', () => {
    const broken = onChecksum(`(true)# ${issuerWriter} > "$GITHUB_WORKSPACE/dist/server/.dev.vars.next"`);
    expect(broken).not.toBe(withoutWriter);
    expect(rule9({ ...files, ci: broken }).length).toBeGreaterThan(0);
  });

  it('accepts the writer with an explicit stdout descriptor — `1>` is a write as `>` is', () => {
    const explicit = ci.replace(/^(\s*printf '# a rebuild emitted new bindings[^\n]*)' > ("\$GITHUB_WORKSPACE\/dist\/server\/\.dev\.vars\.next")/m, `$1' 1> $2`);
    expect(explicit).not.toBe(ci);
    expect(rule9({ ...files, ci: explicit })).toEqual([]);
  });

  it('fails an `|| tee` fallback — a tee that runs only when the checksum fails is no writer', () => {
    const broken = withoutWriter.replace(/^(\s*successor=\$\(printf [^\n]*)\|\| exit 1$/m, '$1|| tee dist/server/.dev.vars.next');
    expect(broken).not.toBe(withoutWriter);
    expect(rule9({ ...files, ci: broken }).length).toBeGreaterThan(0);
  });

  it('fails a step that only mentions the smoke command — a quoted mention is not a run', () => {
    const start = ci.match(/^\s*node scripts\/smoke-idp\.mjs .*$/m)?.[0] ?? '';
    const writer = ci.match(/^\s*printf '# a rebuild emitted new bindings[^\n]*$/m)?.[0] ?? '';
    expect(start).not.toBe('');
    expect(writer).not.toBe('');
    const decoy = `      - name: Mention the smoke\n        run: |\n          echo "bash scripts/smoke.sh"\n${start}\n${writer}\n`;
    const broken = ci.replace(`${start}\n`, '').replace(`${writer}\n`, '').replace(/^(\s*)- name: Smoke test the built Worker/m, () => `${decoy}      - name: Smoke test the built Worker`);
    expect(broken).not.toBe(ci);
    expect(rule9({ ...files, ci: broken }).length).toBeGreaterThan(0);
  });

  // Round 8 (CodeRabbit's replies on round 7): `>>` is one redirect and `2>>` is
  // stderr twice over; a digit glued to an argument is no descriptor; each smoke
  // step is checked for its own start; a smoke command is in command position, an
  // unquoted argument to echo is not a run.
  it('fails a `2>>` standing in for the writer — the second `>` is not a fresh redirect', () => {
    const broken = onChecksum(`true 2>> "$GITHUB_WORKSPACE/dist/server/.dev.vars.next"`);
    expect(broken).not.toBe(withoutWriter);
    expect(rule9({ ...files, ci: broken }).length).toBeGreaterThan(0);
  });

  it('accepts a redirect after an argument that ends in a digit — `x2> path` is stdout', () => {
    const explicit = ci.replace(/^(\s*printf '# a rebuild emitted new bindings[^\n]*)' > ("\$GITHUB_WORKSPACE\/dist\/server\/\.dev\.vars\.next")/m, `$1' x2> $2`);
    expect(explicit).not.toBe(ci);
    expect(rule9({ ...files, ci: explicit })).toEqual([]);
  });

  it('accepts two smoke steps, each with its own start and writer', () => {
    const step = ci.match(/^ {6}- name: Smoke test the built Worker[\s\S]*?(?=^ {6}- name: )/m)?.[0] ?? '';
    expect(step).not.toBe('');
    const twice = ci.replace(step, () => `${step}${step}`);
    expect(twice).not.toBe(ci);
    expect(rule9({ ...files, ci: twice })).toEqual([]);
  });

  it('fails a step that mentions the smoke command unquoted in an echo — an argument is not a run', () => {
    const start = ci.match(/^\s*node scripts\/smoke-idp\.mjs .*$/m)?.[0] ?? '';
    const writer = ci.match(/^\s*printf '# a rebuild emitted new bindings[^\n]*$/m)?.[0] ?? '';
    expect(start).not.toBe('');
    expect(writer).not.toBe('');
    const smokeRun = ci.match(/^\s*.*bash scripts\/smoke\.sh .*$/m)?.[0] ?? '';
    expect(smokeRun).not.toBe('');
    const decoy = `      - name: Mention the smoke\n        run: |\n          echo bash scripts/smoke.sh\n${start}\n${writer}\n`;
    const broken = ci.replace(`${start}\n`, '').replace(`${writer}\n`, '').replace(smokeRun, () => smokeRun.replace('bash scripts/smoke.sh', 'true')).replace(/^(\s*)- name: Smoke test the built Worker/m, () => `${decoy}      - name: Smoke test the built Worker`);
    expect(broken).not.toBe(ci);
    expect(rule9({ ...files, ci: broken }).length).toBeGreaterThan(0);
  });

  // Round 9 (CodeRabbit's last pass on `03d6002`, before it paused): a bare
  // target may end at `)`, an escaped `\)` is no word end, the `- run:` prefix
  // is not part of the command, and `:`/`true` do not execute their arguments.
  it('accepts a bare target that ends before a closing parenthesis — a subshell writes too', () => {
    const wrapped = ci.replace(/^(\s*)(printf '# a rebuild emitted new bindings[^\n]*)' > "\$GITHUB_WORKSPACE\/dist\/server\/\.dev\.vars\.next"/m, '$1($2\' > $GITHUB_WORKSPACE/dist/server/.dev.vars.next)');
    expect(wrapped).not.toBe(ci);
    expect(rule9({ ...files, ci: wrapped })).toEqual([]);
  });

  it('fails an issuer-free secret writer hidden behind an escaped `\\)#` — an escaped parenthesis is no word end', () => {
    const broken = ci.replace(/^(\s*successor=\$\(printf [^\n]*)$/m, `$1; echo x\\)# ; ${secretOnlyWriter} > "$GITHUB_WORKSPACE/dist/server/.dev.vars.next"`);
    expect(broken).not.toBe(ci);
    expect(rule9({ ...files, ci: broken }).length).toBeGreaterThan(0);
  });

  it('accepts a one-line diagnostic step that echoes the smoke command — `- run: echo …` is not a run', () => {
    const withDiagnostic = ci.replace(/^(\s*)- name: Smoke test the built Worker/m, '      - run: echo bash scripts/smoke.sh\n$1- name: Smoke test the built Worker');
    expect(withDiagnostic).not.toBe(ci);
    expect(rule9({ ...files, ci: withDiagnostic })).toEqual([]);
  });

  it('fails a start that is an argument of `:` — not an executed command', () => {
    const broken = ci.replace(/^(\s*)node scripts\/smoke-idp\.mjs /m, '$1: node scripts/smoke-idp.mjs ');
    expect(broken).not.toBe(ci);
    expect(rule9({ ...files, ci: broken }).length).toBeGreaterThan(0);
  });

  // Round 10 (CodeRabbit's replies on round 9): command position is computed
  // from the words — assignments and prefix commands skipped — not from a list
  // of first words, so `env echo node …` prints and `env VAR=… bash …` runs.
  it('fails a start that is only printed — `env echo node …` is an argument of echo', () => {
    const broken = ci.replace(/^(\s*)node scripts\/smoke-idp\.mjs /m, '$1env echo node scripts/smoke-idp.mjs ');
    expect(broken).not.toBe(ci);
    expect(rule9({ ...files, ci: broken }).length).toBeGreaterThan(0);
  });

  it('accepts a one-line diagnostic step that prints the smoke command with printf', () => {
    const withDiagnostic = ci.replace(/^(\s*)- name: Smoke test the built Worker/m, '      - run: printf bash scripts/smoke.sh\n$1- name: Smoke test the built Worker');
    expect(withDiagnostic).not.toBe(ci);
    expect(rule9({ ...files, ci: withDiagnostic })).toEqual([]);
  });

  // Round 11 (RV7, sonnet — REVISE on round 9): three regressions and one
  // older hole, each one line: backslash parity before a `#`, redirections and
  // quotes in the executable word, and the word-end check that always matched.
  const startLine = () => ci.match(/^\s*node scripts\/smoke-idp\.mjs .*$/m)?.[0] ?? '';
  const withStart = (replacement: string) => {
    const start = startLine();
    expect(start).not.toBe('');
    return ci.replace(start, () => start.match(/^\s*/)?.[0] + replacement);
  };

  it('fails a start commented out after an escaped backslash — `\\;#` is a comment', () => {
    expect(rule9({ ...files, ci: withStart('echo done \\\\;# node scripts/smoke-idp.mjs 4603') }).length).toBeGreaterThan(0);
  });

  it('fails a start commented out after an escaped backslash and a space — `\\ #` is a comment', () => {
    expect(rule9({ ...files, ci: withStart('x=\\\\ # node scripts/smoke-idp.mjs 4603') }).length).toBeGreaterThan(0);
  });

  it('fails a start that only prints through a redirection — `echo>log node …`', () => {
    expect(rule9({ ...files, ci: withStart('echo>log node scripts/smoke-idp.mjs 4603') }).length).toBeGreaterThan(0);
  });

  it('fails a start that only prints with an empty quoted word — `echo"" node …`', () => {
    expect(rule9({ ...files, ci: withStart('echo"" node scripts/smoke-idp.mjs 4603') }).length).toBeGreaterThan(0);
  });

  it('fails a start that prints to a redirection after `:` — `:>log node …`', () => {
    expect(rule9({ ...files, ci: withStart(':>log node scripts/smoke-idp.mjs 4603') }).length).toBeGreaterThan(0);
  });

  it('fails a start whose file is not the IdP — `node scripts/smoke-idp.mjs.bak …` is another file', () => {
    expect(rule9({ ...files, ci: withStart('node scripts/smoke-idp.mjs.bak 4603') }).length).toBeGreaterThan(0);
  });
});
