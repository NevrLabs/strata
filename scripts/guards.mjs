#!/usr/bin/env node
/**
 * Guards the controls that live in source shape rather than in behaviour:
 *
 * 1. K1 in `.astro` files, which ESLint cannot parse. The TS rules live in
 *    `eslint.config.mjs`; this closes the remaining hole.
 * 2. K1's own proof: the negative fixture must still fail the real ESLint config.
 * 3. K12: no source file updates or deletes `audit` (the schema triggers are the
 *    second line of defence).
 */
import { spawnSync } from 'node:child_process';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';

import ts from 'typescript';

const failures = [];
const fail = (message) => failures.push(message);

const walk = (dir) =>
  readdirSync(dir).flatMap((entry) => {
    const path = join(dir, entry);
    return statSync(path).isDirectory() ? walk(path) : [path];
  });

const sources = [...walk('src'), 'scripts/guards.mjs', 'astro.config.mjs', 'vitest.config.ts'];

/* 1. K1 in .astro frontmatter. */
const K1 = /env\s*(\.\s*DB\b|\[\s*['"]DB['"]\s*\])|(\.\s*|\[\s*['"])(prepare|batch|exec|withSession)(['"]\s*\])?\s*\(/;
for (const file of sources.filter((path) => path.endsWith('.astro'))) {
  readFileSync(file, 'utf8')
    .split('\n')
    .forEach((line, index) => {
      if (line.trimStart().startsWith('//')) return;
      if (K1.test(line)) fail(`K1: ${file}:${index + 1}: ${line.trim()}`);
    });
}

/* 2. K12: audit is append-only in code, not only in the schema. */
const AUDIT_WRITE = /\b(UPDATE\s+audit|DELETE\s+FROM\s+audit|INSERT\s+INTO\s+audit\s+.*\bON\s+CONFLICT)\b/i;
for (const file of sources.filter((path) => /\.(ts|mjs|astro|js)$/.test(path))) {
  readFileSync(file, 'utf8')
    .split('\n')
    .forEach((line, index) => {
      if (AUDIT_WRITE.test(line)) fail(`K12: ${file}:${index + 1}: ${line.trim()}`);
    });
}

/* 3. K1's proof: every `// expect: <rule>` line in the fixtures is reported with that rule. */
for (const fixture of ['test/fixtures/k1-violation.ts', 'test/fixtures/k1-violation.mjs']) {
  const eslint = spawnSync(
    process.execPath,
    ['node_modules/eslint/bin/eslint.js', '--no-ignore', '--format', 'json', fixture],
    { encoding: 'utf8' },
  );
  let reported;
  try {
    reported = JSON.parse(eslint.stdout)[0].messages;
  } catch {
    fail(`K1: ESLint did not report on ${fixture}: ${eslint.stderr.slice(0, 300)}`);
    continue;
  }
  readFileSync(fixture, 'utf8')
    .split('\n')
    .forEach((line, index) => {
      const want = line.match(/\/\/ expect: (\S+)/)?.[1];
      if (!want) return;
      const hit = reported.some((message) => message.line === index + 1 && message.ruleId === want);
      if (!hit) fail(`K1: ${fixture}:${index + 1} is no longer reported as ${want}: ${line.trim()}`);
    });
}

/* 4. K1 belt and braces: no D1 call in any source file outside the exceptions. */
const EXCEPT = /^src\/(store\/|auth\/sessions\.ts$)/;
for (const file of sources.filter((path) => path.startsWith('src/') && !EXCEPT.test(path))) {
  readFileSync(file, 'utf8')
    .split('\n')
    .forEach((line, index) => {
      if (line.trimStart().startsWith('//') || line.trimStart().startsWith('*')) return;
      if (K1.test(line)) fail(`K1: ${file}:${index + 1}: ${line.trim()}`);
    });
}

/* 5. Deploy secrets: GitHub refuses secret names that start with `GITHUB_`, so
 * the sync credentials are read as `STRATA_GH_*` and mapped to the Worker's own
 * secret names (R-P4 F5). Without this the deploy step always sees `''`. */
const deploy = readFileSync('.github/workflows/deploy.yml', 'utf8');
for (const secret of ['STRATA_GH_APP_ID', 'STRATA_GH_APP_PRIVATE_KEY', 'STRATA_GH_INSTALLATION_ID']) {
  if (!deploy.includes(`secrets.${secret}`)) fail(`deploy: ${secret} is not read from the repo secrets`);
}
for (const [, name] of deploy.matchAll(/secrets\.(GITHUB_(?!TOKEN\b)\w+)/g)) {
  fail(`deploy: GitHub rejects the secret name ${name}; use STRATA_GH_*`);
}

/* 6. A hand-written declaration describes the module it sits beside (S1 §2.8):
 * its exported value names must equal the file's, so a rename cannot leave the
 * `types` condition describing an API the package no longer has. */
const DECLARATION = 'src/plugin/index.d.ts';
const CONSUMER = 'src/plugin/rule6-consumer.ts';
/**
 * The value names a declaration exports, as a strict TypeScript consumer sees
 * them: the checker lists the module's exports, an in-memory consumer then
 * imports each one under a name of its own and names it in a value position,
 * and a name the checker refuses there, or does not resolve to that import, is
 * not a value. So a type never counts, whichever way it is declared or
 * aliased in this file (`export type { T }`, `export { type T }`, a name
 * declared here as a type, wherever it is declared); a name that is both keeps
 * its value; and a type-only alias of a value is not a value either.
 *
 * Rule 6 reads this file alone, and reports a parity mismatch only when
 * nothing was refused. A form it cannot vouch for is refused by name rather
 * than skipped: a star export, `export =`, a re-export from another
 * module, a qualified alias (`import A = ns.P`), an alias whose target does
 * not resolve, any value that comes from another file (the restriction a
 * type-only path carries does not survive a hop through another declaration),
 * or a path at which the checker itself fails. `extraFiles` are files the
 * proofs need.
 */
function declarationProblems(text, actual, extraFiles = {}) {
  const out = [];
  const file = ts.createSourceFile(DECLARATION, text, ts.ScriptTarget.Latest, false, ts.ScriptKind.TS);
  const unreadable = new Set();
  const unread = (statement) => {
    unreadable.add(statement);
    out.push(`an export form rule 6 cannot read: ${statement.getText(file).slice(0, 80)}`);
  };
  for (const statement of file.statements) {
    const fromModule = ts.isExportDeclaration(statement) && statement.moduleSpecifier !== undefined;
    const star = ts.isExportDeclaration(statement) && !(statement.exportClause && ts.isNamedExports(statement.exportClause));
    if (fromModule || star || ts.isImportEqualsDeclaration(statement)) unread(statement);
    else if (ts.isExportAssignment(statement) && statement.isExportEquals) unread(statement);
  }
  // The top-level statement a node sits in, to tell what an unreadable form already refused.
  const statementOf = (node) => {
    let current = node;
    while (current && current.parent && current.parent !== file) current = current.parent;
    return current;
  };
  const options = {
    noEmit: true,
    skipLibCheck: true,
    types: [],
    target: ts.ScriptTarget.ESNext,
    module: ts.ModuleKind.ESNext,
    moduleResolution: ts.ModuleResolutionKind.Bundler,
  };
  const absolute = resolve(DECLARATION);
  const extra = new Map(Object.entries(extraFiles).map(([name, source]) => [resolve(name), source]));
  /** One program over the declaration and the extra files, plus the in-memory files `served` adds. */
  const programFor = (served = {}, oldProgram) => {
    const host = ts.createCompilerHost(options);
    const { getSourceFile, fileExists, readFile } = host;
    const files = new Map([...extra, ...Object.entries(served).map(([name, source]) => [resolve(name), source])]);
    host.fileExists = (name) => files.has(resolve(name)) || fileExists(name);
    host.readFile = (name) => files.get(resolve(name)) ?? readFile(name);
    host.getSourceFile = (name, languageVersion, onError, shouldCreateNewSourceFile) => {
      if (resolve(name) === absolute) return file;
      const source = files.get(resolve(name));
      if (source !== undefined) return ts.createSourceFile(name, source, languageVersion, true);
      return getSourceFile(name, languageVersion, onError, shouldCreateNewSourceFile);
    };
    return ts.createProgram([DECLARATION, ...Object.keys(extraFiles), ...Object.keys(served)], options, host, oldProgram);
  };
  const program = programFor();
  const checker = program.getTypeChecker();
  const module = checker.getSymbolAtLocation(file);
  const exported = module ? checker.getExportsOfModule(module) : [];
  // A name refused here is not judged further and is not reported as a mismatch.
  const refused = new Set();
  const starRefused = file.statements.some((statement) => unreadable.has(statement) && ts.isExportDeclaration(statement) && !(statement.exportClause && ts.isNamedExports(statement.exportClause)));
  for (const symbol of exported) {
    const target = symbol.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(symbol) : symbol;
    const specifier = symbol.declarations?.[0];
    const named = (specifier ?? file).getText(file).slice(0, 80);
    // An export inside, or reached through, a form refused above is not refused twice.
    const inside = (declarations) => (declarations ?? []).some((declaration) => declaration.getSourceFile() === file && unreadable.has(statementOf(declaration)));
    // The local name an export specifier names, so an alias declared by an unreadable form is not refused twice.
    const local = specifier !== undefined && ts.isExportSpecifier(specifier) ? checker.getSymbolAtLocation(specifier.propertyName ?? specifier.name) : undefined;
    // A star export refused above already brought in every name this file does not declare.
    const throughStar = starRefused && !(target.declarations ?? []).some((declaration) => declaration.getSourceFile() === file);
    const fromReexport = inside(symbol.declarations) || inside(target.declarations) || inside(local?.declarations) || throughStar;
    if (target === ts.unknownSymbol || target.declarations === undefined) {
      if (!fromReexport) {
        out.push(`an export whose target rule 6 cannot resolve: ${named}`);
        refused.add(symbol.name);
      }
    } else {
      const foreign = [...new Set(target.declarations.filter((declaration) => declaration.getSourceFile() !== file).map((declaration) => declaration.getSourceFile().fileName))];
      if (foreign.length > 0 && !fromReexport) {
        out.push(`an export whose value comes from another module, which rule 6 does not read: ${named} (${foreign.join(', ')})`);
        refused.add(symbol.name);
      }
    }
  }
  // The consumer names every export in a value position; the checker's answer there is the value list.
  const source = exported.map((symbol, index) => `import { ${JSON.stringify(symbol.name)} as probe$${index} } from './index.js';\nvoid probe$${index};\n`).join('');
  let diagnostics;
  let consumer;
  let checkerOfConsumer;
  try {
    const programWithConsumer = programFor({ [CONSUMER]: source }, program);
    consumer = programWithConsumer.getSourceFile(CONSUMER);
    checkerOfConsumer = programWithConsumer.getTypeChecker();
    diagnostics = consumer ? programWithConsumer.getSemanticDiagnostics(consumer) : null;
  } catch (error) {
    out.push(`an export whose value the checker could not judge: ${exported.map((symbol) => symbol.name).join(', ')} (${String(error.message).slice(0, 80)})`);
    return out;
  }
  if (diagnostics === null) {
    out.push(`the consumer file could not be read: ${CONSUMER}`);
    return out;
  }
  const declared = [];
  for (let index = 0; index < exported.length; index += 1) {
    const [importStatement, useStatement] = consumer.statements.slice(2 * index, 2 * index + 2);
    const refusedAt = diagnostics.some((diagnostic) => diagnostic.start >= importStatement.getStart(consumer) && diagnostic.start < useStatement.getEnd());
    // The operand must resolve to the import itself: a binding that is not a value leaves the name to a
    // global of the same name, and silence there would read as a value.
    const imported = checkerOfConsumer.getSymbolAtLocation(importStatement.importClause.namedBindings.elements[0].name);
    const bound = checkerOfConsumer.getSymbolAtLocation(useStatement.expression.expression);
    if (!refusedAt && imported !== undefined && bound === imported) declared.push(exported[index].name);
  }
  // A refusal already stops the declaration; the parity is reported only when nothing was refused.
  const undocumented = actual.filter((name) => !refused.has(name) && !declared.includes(name));
  const undeclaredAtRuntime = declared.filter((name) => !refused.has(name) && !actual.includes(name));
  if (out.length === 0 && (undocumented.length > 0 || undeclaredAtRuntime.length > 0)) {
    out.push(
      `(the module exports ${undocumented.join(', ') || 'nothing'} that the declaration does not; ` +
        `the declaration names ${undeclaredAtRuntime.join(', ') || 'nothing'} the module does not export)`,
    );
  }
  return out;
}


try {
  const actual = Object.keys(await import('../src/plugin/index.js'));
  // Each negative is refused by exactly the message named: one refusal that is the whole statement refused, or
  // one mismatch that is the whole message (every other problem must be a refusal). A fourth element adds files
  // the checker must see for that proof. Nothing is matched by fragment.
  const CLASS = 'declare class P {}\nexport { P };\n';
  const HOP = { 'src/plugin/p.d.ts': CLASS, 'src/plugin/probe.d.ts': 'export type * from "./p";\n', 'src/plugin/hop.d.ts': 'import * as ns from "./probe";\nimport A = ns.P;\nexport { A as strata };\n' };
  const VIA_HOP = 'import { strata } from "./hop";\nexport { strata };\n';
  const FN = 'export declare function strata(): void;\n';
  const MISSING = '(the module exports strata that the declaration does not; the declaration names nothing the module does not export)';
  const extra = (name) => `(the module exports nothing that the declaration does not; the declaration names ${name} the module does not export)`;
  const refused = (statement) => ({ refused: `an import or export form rule 6 does not read: ${statement}` });
  const negatives = [
    ['an exported alias', FN + 'export { strata as extra };\n', { mismatch: extra('extra') }],
    ['an exported alias under a quoted name', FN + 'export { strata as "s t" };\n', { mismatch: extra('s t') }],
    ['a second declarator on one line', 'export declare const strata: () => void, extra: () => void;\n', { mismatch: extra('extra') }],
    ['a star export', 'export * from "./other";\n', refused('export * from "./other";')],
    ['a type exported as the function', 'interface StrataOptions { site: string }\nexport type { StrataOptions as strata };\n', { mismatch: MISSING }],
    ['a type exported as the function, inline modifier', 'interface StrataOptions { site: string }\nexport { type StrataOptions as strata };\n', { mismatch: MISSING }],
    ['a type exported as the function, declared after its use', 'export { StrataOptions as strata };\ninterface StrataOptions { site: string }\n', { mismatch: MISSING }],
    ['a type exported as the function, declared before its use', 'interface StrataOptions { site: string }\nexport { StrataOptions as strata };\n', { mismatch: MISSING }],
    ['a class exported as the function under export type', 'declare class P {}\nexport type { P as strata };\n', { mismatch: MISSING }],
    ['a class exported as the function under an inline type', 'declare class P {}\nexport { type P as strata };\n', { mismatch: MISSING }],
    ['a type imported as a type and exported as the function', 'import type { StrataOptions } from "./probe";\nexport { StrataOptions as strata };\n', { mismatch: MISSING }, { 'src/plugin/probe.ts': 'export type StrataOptions = { a: 1 };\n' }],
    ['a value imported as a type and exported as the function', 'import type { P } from "./probe";\nexport { P as strata };\n', { mismatch: MISSING }, { 'src/plugin/probe.ts': CLASS }],
    ['a class imported and exported as the function', 'import { P } from "./probe";\nexport { P as strata };\n', refused('import { P } from "./probe";'), { 'src/plugin/probe.ts': CLASS }],
    ['a value imported with an inline type and exported as the function', 'import { type P } from "./probe";\nexport { P as strata };\n', refused('import { type P } from "./probe";'), { 'src/plugin/probe.ts': CLASS }],
    ['a class reached through a type-only export', 'import { P } from "./probe";\nexport { P as strata };\n', refused('import { P } from "./probe";'), { 'src/plugin/probe.ts': 'declare class P {}\nexport type { P };\n' }],
    ['a class reached through a type-only star export', 'import { P } from "./probe";\nexport { P as strata };\n', refused('import { P } from "./probe";'), { 'src/plugin/probe.d.ts': 'export type * from "./p";\n', 'src/plugin/p.d.ts': CLASS }],
    ['a class reached through an ordinary star export', 'import { P } from "./probe";\nexport { P as strata };\n', refused('import { P } from "./probe";'), { 'src/plugin/probe.d.ts': 'export * from "./p";\n', 'src/plugin/p.d.ts': CLASS }],
    ['a qualified alias in this file', 'import * as ns from "./probe";\nimport A = ns.P;\nexport { A as strata };\n', refused('import A = ns.P;'), { 'src/plugin/probe.d.ts': 'export type * from "./p";\n', 'src/plugin/p.d.ts': CLASS }],
    ['a qualified alias exported directly in this file', 'import * as ns from "./probe";\nexport import strata = ns.P;\n', refused('export import strata = ns.P;'), { 'src/plugin/probe.d.ts': 'export type * from "./p";\n', 'src/plugin/p.d.ts': CLASS }],
    ['a qualified alias in another file, exported through it', VIA_HOP, refused('import { strata } from "./hop";'), HOP],
    ['a qualified alias exported directly in another file', VIA_HOP, refused('import { strata } from "./hop";'), { ...HOP, 'src/plugin/hop.d.ts': 'import * as ns from "./probe";\nexport import strata = ns.P;\n' }],
    ['the same hop without the type keyword', VIA_HOP, refused('import { strata } from "./hop";'), { ...HOP, 'src/plugin/probe.d.ts': 'export * from "./p";\n' }],
    ['the same hop with the class declared global in this file', VIA_HOP + 'declare global { class P {} }\n', refused('declare global { class P {} }'), { ...HOP, 'src/plugin/p.d.ts': 'export { P };\n' }],
    ['an unrelated star beside the hop', VIA_HOP + 'export * from "./empty";\n', refused('import { strata } from "./hop";'), { ...HOP, 'src/plugin/empty.d.ts': 'export const e: number;\n' }],
    ['a default export of the function', FN + 'export default strata;\n', refused('export default strata;')],
    ['a global augmentation', FN + 'declare global { const x: number }\n', refused('declare global { const x: number }')],
    ['a module augmentation', FN + 'declare module "./index.js" { export const extra: number }\n', refused('declare module "./index.js" { export const extra: number }')],
    ['a type-only export under a global name, the function absent', 'interface fetch { a: 1 }\nexport { fetch as strata };\n', { mismatch: MISSING }],
    ['a namespace that holds only a type as the function', 'declare namespace strata { type T = 1 }\nexport { strata };\n', { mismatch: MISSING }],
    ['a value alias of the value under a prototype name', FN + 'export { strata as toString };\n', { mismatch: extra('toString') }],
    ['a name that is both a type and a value, exported again', FN + 'export type strata = string;\nexport { strata as extra };\n', { mismatch: extra('extra') }],
    ['a value whose target cannot be resolved', 'import { missing } from "./nowhere";\nexport { missing as strata };\n', refused('import { missing } from "./nowhere";')],
    ['a re-export from another module', 'export { StrataOptions as extra } from "./other";\n', refused('export { StrataOptions as extra } from "./other";')],
    ['an export assignment', 'declare const strata: () => void;\nexport = strata;\n', refused('export = strata;')],
    ['a namespace import', 'import * as ns from "./probe";\n', refused('import * as ns from "./probe";'), { 'src/plugin/probe.ts': CLASS }],
  ];
  for (const [what, text, expected, files] of negatives) {
    const found = declarationProblems(text, ['strata'], files);
    const REFUSAL = 'an import or export form rule 6 does not read: ';
    const refusals = found.filter((problem) => problem.startsWith(REFUSAL));
    const others = found.filter((problem) => !problem.startsWith(REFUSAL));
    const ok = 'refused' in expected
      ? others.length === 0 && refusals.includes(expected.refused)
      : found.length === 1 && found[0] === expected.mismatch;
    if (!ok) fail(`types: rule 6 no longer refuses ${what}: ${found.join('; ') || 'no problem'}`);
  }
  // The matcher itself, on results it must refuse: a wrong name, no name, a longer name, a split message.
  for (const [what, found, expected] of [
    ['a refusal naming another export', ['an import or export form rule 6 does not read: import { strata2 } from "./hop";'], refused('import { strata } from "./hop";')],
    ['a refusal naming no export', ['an import or export form rule 6 does not read: import {  } from "./hop";'], refused('import { strata } from "./hop";')],
    ['a refusal naming a longer export', ['an import or export form rule 6 does not read: import { strataπ } from "./hop";'], refused('import { strata } from "./hop";')],
    ['a mismatch beside a refusal', ['an import or export form rule 6 does not read: export * from "./other";', MISSING], { mismatch: MISSING }],
    ['a mismatch naming another export', [extra('extra2')], { mismatch: extra('extra') }],
    ['a mismatch naming more than the export', ['(the module exports strata that the declaration does not; the declaration names extra the module does not export)'], { mismatch: MISSING }],
  ]) {
    const REFUSAL = 'an import or export form rule 6 does not read: ';
    const refusals = found.filter((problem) => problem.startsWith(REFUSAL));
    const others = found.filter((problem) => !problem.startsWith(REFUSAL));
    const ok = 'refused' in expected ? others.length === 0 && refusals.includes(expected.refused) : found.length === 1 && found[0] === expected.mismatch;
    if (ok) fail(`types: the matcher accepts ${what}`);
  }
  // A correct declaration must pass, so the negatives are not refused merely for existing.
  for (const [what, text, files] of [
    ['the function alone', FN],
    ['the function under its interface', 'interface StrataOptions { site: string }\nexport declare function strata(options?: StrataOptions): void;\n'],
    ['the function and its type under a second name', 'interface StrataOptions { site: string }\n' + FN + 'export { StrataOptions as Options };\n'],
    ['the function and its value under a type-only second name', FN + 'export { type strata as Strata };\n'],
    ['a type-only alias of the value', FN + 'export type { strata as extra };\n'],
    ['a type-only alias of the value under a prototype name', FN + 'export type { strata as toString };\n'],
    ['a type under a prototype name', FN + 'export interface toString {}\n'],
    ['a type under a global name, beside the function', FN + 'export interface fetch {}\n'],
    ['a value under a global name as the function', 'declare function fetch(): void;\nexport { fetch as strata };\n'],
    ['a value exported under a quoted name', 'declare function impl(): void;\nexport { impl as "strata" };\n'],
    ['the shipped shape: a type import, an interface, the function', 'import type { StarlightPlugin } from "@astrojs/starlight/types";\nexport interface StrataOptions { levels?: string[] }\nexport function strata(options?: StrataOptions): StarlightPlugin;\n'],
    ['a local class under the function name', 'declare class P {}\nexport { P as strata };\n'],
    ['a local enum under the function name', 'export declare enum strata { A }\n'],
    ['a local namespace with a value under the function name', 'declare namespace strata { export const x: number }\nexport { strata };\n'],
    ['a type-only namespace import, used in a type', 'import type * as probe from "./probe";\nexport declare const strata: () => probe.P;\n', { 'src/plugin/probe.ts': 'export type P = { a: 1 };\n' }],
    ['an augmentation in another file, which no consumer sees', FN, { 'src/plugin/aug.d.ts': 'declare module "./index.js" { export const more: number }\n' }],
  ]) {
    const found = declarationProblems(text, ['strata'], files);
    if (found.length > 0) fail(`types: rule 6 refuses ${what}, which is a correct declaration: ${found.join('; ')}`);
  }
  for (const problem of declarationProblems(readFileSync(DECLARATION, 'utf8'), actual)) {
    fail(`types: ${DECLARATION} and src/plugin/index.js disagree ${problem}`);
  }
} catch (error) {
  fail(`types: ${DECLARATION} is missing or unreadable, or the module does not load: ${error.message}`);
}

/* Report: a guard that cannot fail proves nothing. */
if (failures.length > 0) {
  for (const message of failures) console.error(message);
  console.error(`guards: ${failures.length} failure(s)`);
  process.exit(1);
}
console.log('guards: ok');

