/* Rule 9 of scripts/guards.mjs, as a pure function so its own proof can be a test
 * (test/scripts/rule9.test.ts): the rule takes the files as text and returns its
 * failures; the guard script reads the files and reports them. */
/* 9. The smoke's issuer is local (#79): the smoke never reads the live issuer from
 * wrangler.jsonc, every bindings file the smoke or the step's proofs write names a
 * loopback issuer beside the session secret, and the smoke step starts the fake IdP
 * beside the preview. A smoke that can go red for a reason outside the repository is
 * not a gate on the code.
 *
 * The rule reads text, so it reads it as the shell would: a `#` that begins a word
 * outside strings ends the line, a redirect counts only outside strings, every
 * occurrence of the secret is checked, the start must be in every step that runs
 * the smoke (a quoted mention is not a run), a bare target ends where the shell
 * token does, `1>` is stdout as `>` is and `2>` is not, `||` is not a pipeline,
 * and a live issuer the rule cannot read is a failure, not a pass. */
const SECRET = 'SESSION_SECRET=smoke-session-secret-0123456789abcdef';
// The issuer at the payload's own line start: `\nOIDC_ISSUER=` — a commented
// `\n# OIDC_ISSUER=` writes no issuer.
const LOOPBACK = /\\nOIDC_ISSUER=\\?"http:\/\/127\.0\.0\.1:\d+\\?"\\n/;
// The bindings path as a redirect target: quoted, or bare (`$GITHUB_WORKSPACE/…`
// unquoted is valid shell too) and ending where the shell token does — at
// whitespace, an operator or a closing parenthesis; a path that merely starts
// with the bindings name is another file.
const TARGET = '("[^"]*\\.dev\\.vars(\\.next)?"|[^\\s;|&]*\\.dev\\.vars(\\.next)?(?![^\\s;|&)]))';
// `>` and `>>`; the stdout descriptor is read in `writesBindings`.
const REDIRECT = new RegExp(`^>{1,2}\\s*${TARGET}`);
const TEE = new RegExp(`^\\|\\s*tee\\s+${TARGET}`);

/** Walks one line outside strings: `visit(i, c)` runs for each character the shell
 * would read as syntax; `"` and `'` open strings, `\` escapes inside `"` and
 * inside ANSI-C `$'…'` (in a plain `'…'` a backslash is an ordinary character),
 * and outside strings a `\` makes the next character literal — `\>` is an
 * argument, not a redirect. */
function outsideStrings(line, visit) {
  let quote = '';
  let ansiC = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (quote) {
      if ((quote === '"' || ansiC) && c === '\\') i++;
      else if (c === quote) quote = '';
      continue;
    }
    if (c === '\\') {
      i++;
      continue;
    }
    if (c === "'" || c === '"') {
      quote = c;
      ansiC = c === "'" && line[i - 1] === '$';
      continue;
    }
    if (visit(i, c)) return true;
  }
  return false;
}

/** The line without its comment: a `#` that begins a word — after whitespace or an
 * operator (`;`, `&`, `|`, a parenthesis) — outside strings. `{` is a reserved
 * word, not an operator, so `diagnostic{#` is one word and what follows runs. */
const uncomment = (line) => {
  let end = line.length;
  outsideStrings(line, (i, c) => {
    if (c === '#' && (i === 0 || /[\s;&|()]/.test(line[i - 1])) && (line.slice(0, Math.max(i - 1, 0)).match(/\\*$/)?.[0].length ?? 0) % 2 === 0) {
      end = i;
      return true;
    }
    return false;
  });
  return line.slice(0, end);
};

/** Every secret occurrence on the line is followed by the loopback issuer before
 * the next occurrence or the end of the line. */
const issuerBesideEverySecret = (line) => {
  for (let at = line.indexOf(SECRET); at !== -1; at = line.indexOf(SECRET, at + 1)) {
    const next = line.indexOf(SECRET, at + 1);
    if (!LOOPBACK.test(line.slice(at, next === -1 ? undefined : next))) return false;
  }
  return true;
};

/** The line writes the bindings file: a `>` or a `| tee` outside strings whose
 * target is the bindings path. `>>` is one redirect, seen at its first `>`. A run
 * of digits right before the `>` is a descriptor only when it stands alone as a
 * word: `2>` and `21>` are not stdout, `1>` is; glued to an argument (`x2>`) the
 * `>` is still stdout's redirect. `||` and `|&` are not pipelines: a tee that
 * runs only when the checksum fails writes nothing. */
const writesBindings = (line) =>
  outsideStrings(line, (i, c) => {
    if (c === '>') {
      if (line[i - 1] === '>') return false;
      let k = i;
      while (k > 0 && /[0-9]/.test(line[k - 1])) k--;
      if (k < i && (k === 0 || /[\s;&|()]/.test(line[k - 1]))) return line.slice(k, i) === '1' && REDIRECT.test(line.slice(i));
      return REDIRECT.test(line.slice(i));
    }
    if (c === '|') {
      if (line[i + 1] === '|' || line[i - 1] === '|' || line[i + 1] === '&') return false;
      return TEE.test(line.slice(i));
    }
    return false;
  });

export function rule9({ smoke, ci, wrangler, idpExists }) {
  const failures = [];
  const ciLines = ci.split('\n').map(uncomment);
  const smokeActive = smoke.split('\n').map(uncomment).join('\n');
  if (/OIDC_ISSUER[^\n]*wrangler\.jsonc|wrangler\.jsonc[^\n]*OIDC_ISSUER/.test(smokeActive)) {
    failures.push('smoke: scripts/smoke.sh reads OIDC_ISSUER from wrangler.jsonc — the live issuer; it must name the loopback fake');
  }
  // The issuer is required in the write itself: a later `grep` of the file is a read, not a write.
  if (!new RegExp(String.raw`SESSION_SECRET=smoke-session-secret-0123456789abcdef\\nOIDC_ISSUER=\\?"http://127\.0\.0\.1:\d+\\?"\\n' >\s*"\$THROWAWAY"`).test(smokeActive)) {
    failures.push('smoke: scripts/smoke.sh writes no loopback OIDC_ISSUER beside the session secret in its throwaway write');
  }
  // The lines that carry the secret each carry the loopback issuer beside every
  // occurrence (the step's checksum line does too, so it costs nothing), and one of
  // them is a real write — `successor=$(printf … | sha256sum)` computes a checksum,
  // it writes nothing, and neither does a comment or an echo shaped like one.
  const secretLines = new Set();
  ciLines.forEach((line, i) => {
    if (line.includes(SECRET)) secretLines.add(i);
  });
  const stepOf = (i) => {
    for (let j = i; j >= 0; j--) if (/^\s*- (name|uses|run):/.test(ciLines[j])) return j;
    return -1;
  };
  const writerSteps = new Set();
  let issuerBesideEvery = true;
  for (const i of secretLines) {
    if (!issuerBesideEverySecret(ciLines[i])) issuerBesideEvery = false;
    if (writesBindings(ciLines[i])) writerSteps.add(stepOf(i));
  }
  // The steps that run the smoke are those that name scripts/smoke.sh as a word
  // outside strings in command position of its simple command. Command position
  // is computed from the words that precede it: assignments (`VAR=…`) and
  // prefix commands are skipped — `env` over its assignments, `command` over its
  // flags — and the word is an argument, not a run, when the executable is a
  // command that never executes its arguments (`echo`, `printf`, `:`, `true`,
  // `set`, …). So `env SMOKE_SHIM=… bash scripts/smoke.sh` runs and
  // `env echo node scripts/smoke-idp.mjs` only prints. A quoted mention is not
  // a word at all; the YAML's `- run:` prefix is not part of the command. Each
  // such step must start the fake IdP itself and hold a real write of the
  // bindings file: a start and a writer parked together in another job serve no
  // smoke. A writer in another step still carries the issuer beside every
  // secret, or fails above. A prefix the rule does not know leaves its first
  // argument as the executable — a run, so refused, never waved through.
  // Redirections are not words and quotes do not rename: `echo>log node …`
  // prints, `echo"" node …` prints. A `#` is a comment start only when the
  // character before it is a word boundary that is not itself escaped — an
  // even run of backslashes (so `\)#` is no comment and `\\;#` is one).
  const PREFIX = new Set(['env', 'command', 'exec', 'time', 'nohup', 'nice', 'builtin', 'sudo', 'timeout', 'setsid']);
  const NO_RUN = new Set(['echo', 'printf', ':', 'true', 'false', 'return', 'exit', 'set', 'unset', 'shift', 'export', 'local', 'readonly', 'declare', 'alias', 'umask', 'cd', 'pushd', 'popd', 'wait', 'test', '[', 'let', 'read']);
  const ASSIGNMENT = /^[A-Za-z_][A-Za-z0-9_]*=/;
  const executableOf = (head) => {
    const words = head.replace(/[<>][^\s]*/g, ' ').trim().split(/\s+/).filter(Boolean);
    let k = 0;
    while (words[k] !== undefined) {
      const w = words[k];
      if (ASSIGNMENT.test(w)) k += 1;
      else if (PREFIX.has(w)) {
        k += 1;
        if (w === 'env') while (ASSIGNMENT.test(words[k] ?? '')) k += 1;
        else if (w !== 'exec' && w !== 'time') while (/^-/.test(words[k] ?? '')) k += 1;
      } else break;
    }
    return (words[k] ?? '').replace(/["']/g, '');
  };
  const names = (line, word) => {
    let lastSeparator = -1;
    return outsideStrings(line, (j, c) => {
      if (';&|()'.includes(c)) lastSeparator = j;
      if (c !== word[0] || !line.startsWith(word, j)) return false;
      if (!/^([\s;&|<>)]|$)/.test(line[j + word.length] ?? '')) return false;
      return !NO_RUN.has(executableOf(line.slice(lastSeparator + 1, j)));
    });
  };
  const smokeSteps = new Set();
  const startSteps = new Set();
  ciLines.forEach((line, i) => {
    const body = line.replace(/^\s*- run:\s*/, '');
    if (names(body, 'bash scripts/smoke.sh')) smokeSteps.add(stepOf(i));
    if (names(body, 'node scripts/smoke-idp.mjs')) startSteps.add(stepOf(i));
  });
  if (secretLines.size === 0 || !issuerBesideEvery || writerSteps.size === 0) {
    failures.push('smoke: a bindings file the smoke step writes names no loopback OIDC_ISSUER beside every session secret, or no active write of the bindings file remains');
  } else if (smokeSteps.size === 0 || [...smokeSteps].some((step) => !startSteps.has(step) || !writerSteps.has(step))) {
    failures.push('smoke: a step that runs scripts/smoke.sh neither starts scripts/smoke-idp.mjs beside the preview nor writes the bindings file in that step');
  }
  // The live issuer is refused wherever it appears — a new writer, an appended line,
  // another secret — compared by host and without case, so a trailing dot or upper
  // case cannot slip past. The key is read with JSONC's optional spacing, and a file
  // it cannot be read from is a failure: a check that silently skips is no check.
  const live = wrangler.match(/"OIDC_ISSUER"\s*:\s*"([^"]+)"/)?.[1] ?? '';
  let liveHost = '';
  try { liveHost = new URL(live).hostname.toLowerCase(); } catch { liveHost = ''; }
  if (!liveHost) {
    failures.push('wrangler.jsonc: OIDC_ISSUER is absent or not a URL — rule 9 cannot compare the smoke against the live issuer');
  } else if (smoke.toLowerCase().includes(liveHost) || ci.toLowerCase().includes(liveHost)) {
    failures.push(`smoke: the live issuer ${live} is named in scripts/smoke.sh or the smoke step; only the loopback fake may be`);
  }
  if (!idpExists) {
    failures.push('smoke: scripts/smoke-idp.mjs is missing');
  }
  return failures;
}
