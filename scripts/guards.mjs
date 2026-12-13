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
/**
 * Rule 6 reads this file alone, and reads only a declaration it can read in
 * full. A file with no import or export is a global script, not a module, and
 * is refused whole. Otherwise it admits `import type`, declarations whose name
 * is an identifier, `export { a as b }` of a name this file declares, and
 * `export {}`. Every other form is refused by name, quoting the whole
 * statement: any other import, a star, a re-export, `export =`,
 * `export default`, `export as namespace`, `import A = ns.P`, a module or
 * global augmentation here or in any file this one loads, and every destructured
 * declaration that is exported or whose name an export list names, each once. The names
 * it exports are those of its declarations with `export`, and, when the file
 * has no export statement, of every value declaration, which a declaration
 * file exports there (an import alone changes nothing), plus each
 * `export { a as b }` of a value this file declares, in whatever order the
 * two appear. A binding is always the file's own declaration under that name,
 * never the export clause's identifier: a name only an `import type` binds is
 * a type, and a name both an import and a declaration share is the declared
 * value. Of those names, the value list is the ones the checker binds to a
 * value whose every declaration is in this file, so a type never counts. A
 * parity mismatch is reported only when nothing was refused. `extraFiles`
 * serve the proofs.
 */
function declarationProblems(text, actual, extraFiles = {}) {
  const out = [];
  const file = ts.createSourceFile(DECLARATION, text, ts.ScriptTarget.Latest, false, ts.ScriptKind.TS);
  const REFUSED = 'an import or export form rule 6 does not read: ';
  // Each statement is refused once, whatever names it binds or how many lists name it.
  const refused = new Set();
  const refuse = (statement) => {
    if (refused.has(statement)) return;
    refused.add(statement);
    out.push(REFUSED + statement.getText(file));
  };
  const modifiersOf = (node) => (ts.getModifiers(node) ?? []).map((modifier) => modifier.kind);
  if (file.externalModuleIndicator === undefined) {
    out.push('a declaration file with no import or export is a global script, not a module, which rule 6 does not read');
    return out;
  }
  // In a declaration file, a value declared without `export` is exported unless the file has an export
  // statement; with one, it is a local. The binder's own rule, so the value list follows it.
  const explicit = file.statements.some((statement) => ts.isExportDeclaration(statement) || ts.isExportAssignment(statement));
  // The value declarations of this file, by name: what an export specifier's local name may bind to. The
  // statements are read once for these, then the export lists are resolved, so order does not matter.
  const values = new Map();
  // The declarations that bind their names through a pattern, with the names: not readable as a value.
  const patterns = [];
  const lists = [];
  const boundNames = (name) => {
    if (ts.isIdentifier(name)) return [name.text];
    const elements = ts.isObjectBindingPattern(name) || ts.isArrayBindingPattern(name) ? name.elements : [];
    return elements.flatMap((element) => (ts.isBindingElement(element) ? boundNames(element.name) : []));
  };
  // The names to judge: this file's own declaration under each, and the name it is exported under.
  const names = [];
  const declaresValue = (statement) => !ts.isInterfaceDeclaration(statement) && !ts.isTypeAliasDeclaration(statement);
  for (const statement of file.statements) {
    if (ts.isImportDeclaration(statement)) {
      if (statement.importClause?.isTypeOnly !== true) refuse(statement);
    } else if (ts.isExportDeclaration(statement)) {
      const list = statement.exportClause && ts.isNamedExports(statement.exportClause) ? statement.exportClause : undefined;
      if (statement.moduleSpecifier !== undefined || list === undefined) refuse(statement);
      else if (!statement.isTypeOnly) lists.push(...list.elements.filter((element) => !element.isTypeOnly));
    } else if (ts.isImportEqualsDeclaration(statement) || ts.isExportAssignment(statement) || ts.isNamespaceExportDeclaration(statement)) {
      refuse(statement);
    } else if (ts.isModuleDeclaration(statement) && (ts.isStringLiteral(statement.name) || ts.isGlobalScopeAugmentation(statement))) {
      refuse(statement);
    } else {
      const declared = ts.isVariableStatement(statement) ? [...statement.declarationList.declarations] : statement.name ? [statement] : [];
      for (const declaration of declared) {
        if (!declaresValue(statement)) continue;
        if (ts.isIdentifier(declaration.name)) {
          const list = values.get(declaration.name.text) ?? [];
          list.push(declaration);
          values.set(declaration.name.text, list);
        } else patterns.push({ statement, bound: boundNames(declaration.name) });
      }
      const modifiers = modifiersOf(statement);
      const exported = modifiers.includes(ts.SyntaxKind.ExportKeyword) || (!explicit && declaresValue(statement));
      if (modifiers.includes(ts.SyntaxKind.DefaultKeyword)) refuse(statement);
      else if (exported) {
        // A name rule 6 can read is an identifier; a destructured export is refused like any other form.
        for (const declaration of declared) {
          if (ts.isIdentifier(declaration.name)) names.push({ declaration, exported: declaration.name.text });
          else refuse(statement);
        }
      }
    }
  }
  for (const element of lists) {
    const local = (element.propertyName ?? element.name).text;
    // A name bound through a pattern is a value this reader cannot read: every statement binding it is refused
    // whole, whether or not another statement declares the same name plainly.
    for (const pattern of patterns) if (pattern.bound.includes(local)) refuse(pattern.statement);
    const declared = values.get(local);
    if (declared !== undefined) for (const declaration of declared) names.push({ declaration, exported: element.name.text });
  }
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
  const host = ts.createCompilerHost(options);
  const { getSourceFile, fileExists, readFile } = host;
  host.fileExists = (name) => resolve(name) === absolute || extra.has(resolve(name)) || fileExists(name);
  host.readFile = (name) => extra.get(resolve(name)) ?? readFile(name);
  host.getSourceFile = (name, languageVersion, onError, shouldCreateNewSourceFile) => {
    if (resolve(name) === absolute) return file;
    const source = extra.get(resolve(name));
    if (source !== undefined) return ts.createSourceFile(name, source, languageVersion, true);
    return getSourceFile(name, languageVersion, onError, shouldCreateNewSourceFile);
  };
  // Only this file is a root: another file is read when this one imports it, as a consumer would reach it.
  const program = ts.createProgram([DECLARATION], options, host);
  const checker = program.getTypeChecker();
  // A file this one loads may augment it; what that adds is not declared here, so the augmentation is refused by name.
  for (const loaded of program.getSourceFiles()) {
    if (loaded === file) continue;
    for (const statement of loaded.statements) {
      if (!ts.isModuleDeclaration(statement) || !ts.isStringLiteral(statement.name)) continue;
      const augmented = checker.getSymbolAtLocation(statement.name);
      if (augmented !== undefined && (augmented.declarations ?? []).some((declaration) => declaration.getSourceFile() === file)) {
        out.push(`an augmentation in another file, which rule 6 does not read: ${loaded.fileName.split('/').pop()}: ${statement.getText(loaded)}`);
      }
    }
  }
  const declared = [];
  for (const { declaration, exported } of names) {
    // Read at the declaration itself: a name an import and a declaration share is one symbol with both
    // meanings, and a namespace of types alone carries no value flag.
    const symbol = checker.getSymbolAtLocation(declaration.name);
    const inThisFile = symbol !== undefined && (symbol.flags & ts.SymbolFlags.Value) !== 0 && (symbol.declarations ?? []).length > 0 && symbol.declarations.every((node) => node.getSourceFile() === file);
    if (inThisFile) declared.push(exported);
  }
  const undocumented = actual.filter((name) => !declared.includes(name));
  const undeclaredAtRuntime = [...new Set(declared)].filter((name) => !actual.includes(name));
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
  // A negative is accepted only when every problem is a refusal and every refusal named is exactly a whole
  // statement refused, or when there is exactly one
  // problem and it is exactly the whole mismatch. Nothing is matched by fragment. A fourth element adds files
  // the checker must see for that proof.
  const CLASS = 'declare class P {}\nexport { P };\n';
  const HOP = { 'src/plugin/p.d.ts': CLASS, 'src/plugin/probe.d.ts': 'export type * from "./p";\n', 'src/plugin/hop.d.ts': 'import * as ns from "./probe";\nimport A = ns.P;\nexport { A as strata };\n' };
  const VIA_HOP = 'import { strata } from "./hop";\nexport { strata };\n';
  const FN = 'export declare function strata(): void;\n';
  const MISSING = '(the module exports strata that the declaration does not; the declaration names nothing the module does not export)';
  const extra = (name) => `(the module exports nothing that the declaration does not; the declaration names ${name} the module does not export)`;
  const both = (name) => `(the module exports strata that the declaration does not; the declaration names ${name} the module does not export)`;
  const REFUSAL = 'an import or export form rule 6 does not read: ';
  const refused = (...statements) => ({ refused: statements.map((statement) => REFUSAL + statement) });
  const AUGMENT = 'an augmentation in another file, which rule 6 does not read: aug.d.ts: declare module "./index.js" { export const more: number }';
  const SCRIPT = 'a declaration file with no import or export is a global script, not a module, which rule 6 does not read';
  const accepts = (found, expected) =>
    'refused' in expected
      ? found.every((problem) => problem.startsWith(REFUSAL) || problem.startsWith('an augmentation in another file') || problem === SCRIPT) && expected.refused.every((message) => found.includes(message)) && found.length === expected.refused.length
      : found.length === 1 && found[0] === expected.mismatch;
  const negatives = [
    ['an exported alias', FN + 'export { strata as extra };\n', { mismatch: extra('extra') }],
    ['an exported alias under a quoted name', FN + 'export { strata as "s t" };\n', { mismatch: extra('s t') }],
    ['a second declarator on one line', 'export declare const strata: () => void, extra: () => void;\n', { mismatch: extra('extra') }],
    ['a star export', 'export * from "./other";\n', refused('export * from "./other";')],
    ['a type exported as the function', 'interface StrataOptions { site: string }\nexport type { StrataOptions as strata };\n', { mismatch: MISSING }],
    ['a type exported as the function, inline modifier', 'interface StrataOptions { site: string }\nexport { type StrataOptions as strata };\n', { mismatch: MISSING }],
    ['a type exported as the function, declared after its use', 'export { StrataOptions as strata };\ninterface StrataOptions { site: string }\n', { mismatch: MISSING }],
    ['a type exported as the function, declared before its use', 'interface StrataOptions { site: string }\nexport { StrataOptions as strata };\n', { mismatch: MISSING }],
    ['a class exported as the function under export type', 'export declare class P {}\nexport type { P as strata };\n', { mismatch: both('P') }],
    ['a class exported as the function under an inline type', 'export declare class P {}\nexport { type P as strata };\n', { mismatch: both('P') }],
    ['a type imported as a type and exported as the function', 'import type { StrataOptions } from "./probe";\nexport { StrataOptions as strata };\n', { mismatch: MISSING }, { 'src/plugin/probe.ts': 'export type StrataOptions = { a: 1 };\n' }],
    ['a value imported as a type and exported as the function', 'import type { P } from "./probe";\nexport { P as strata };\n', { mismatch: MISSING }, { 'src/plugin/probe.ts': CLASS }],
    ['a type-only import of this file re-exported as the function', 'declare class Impl {}\nexport type { Impl };\nimport type { Impl as T } from "./index.js";\nexport { T as strata };\n', { mismatch: MISSING }],
    ['the same in shorthand', 'declare class Impl {}\nexport type { Impl };\nimport type { Impl as strata } from "./index.js";\nexport { strata };\n', { mismatch: MISSING }],
    ['a type-only namespace import exported as the function', 'import type * as ns from "./probe";\nexport { ns as strata };\n', { mismatch: MISSING }, { 'src/plugin/probe.ts': CLASS }],
    ['the same through another file', 'declare class Impl {}\nexport type { Impl };\nimport type { T } from "./hop";\nexport { T as strata };\n', { mismatch: MISSING }, { 'src/plugin/hop.d.ts': 'export type { Impl as T } from "./index.js";\n' }],
    ['the same in shorthand through another file', 'declare class Impl {}\nexport type { Impl };\nimport type { strata } from "./hop";\nexport { strata };\n', { mismatch: MISSING }, { 'src/plugin/hop.d.ts': 'export type { Impl as strata } from "./index.js";\n' }],
    ['a default type import exported as the function', 'declare class Impl {}\nexport type { Impl };\nimport type T from "./hop";\nexport { T as strata };\n', { mismatch: MISSING }, { 'src/plugin/hop.d.ts': 'export type { Impl as default } from "./index.js";\n' }],
    ['a class imported and exported as the function', 'import { P } from "./probe";\nexport { P as strata };\n', refused('import { P } from "./probe";'), { 'src/plugin/probe.ts': CLASS }],
    ['a value imported with an inline type and exported as the function', 'import { type P } from "./probe";\nexport { P as strata };\n', refused('import { type P } from "./probe";'), { 'src/plugin/probe.ts': CLASS }],
    ['a class reached through a type-only export', 'import { P } from "./probe";\nexport { P as strata };\n', refused('import { P } from "./probe";'), { 'src/plugin/probe.ts': 'declare class P {}\nexport type { P };\n' }],
    ['a class reached through a type-only star export', 'import { P } from "./probe";\nexport { P as strata };\n', refused('import { P } from "./probe";'), { 'src/plugin/probe.d.ts': 'export type * from "./p";\n', 'src/plugin/p.d.ts': CLASS }],
    ['a class reached through an ordinary star export', 'import { P } from "./probe";\nexport { P as strata };\n', refused('import { P } from "./probe";'), { 'src/plugin/probe.d.ts': 'export * from "./p";\n', 'src/plugin/p.d.ts': CLASS }],
    ['a qualified alias in this file', 'import * as ns from "./probe";\nimport A = ns.P;\nexport { A as strata };\n', refused('import * as ns from "./probe";', 'import A = ns.P;'), { 'src/plugin/probe.d.ts': 'export type * from "./p";\n', 'src/plugin/p.d.ts': CLASS }],
    ['a qualified alias exported directly in this file', 'import * as ns from "./probe";\nexport import strata = ns.P;\n', refused('import * as ns from "./probe";', 'export import strata = ns.P;'), { 'src/plugin/probe.d.ts': 'export type * from "./p";\n', 'src/plugin/p.d.ts': CLASS }],
    ['a qualified alias in another file, exported through it', VIA_HOP, refused('import { strata } from "./hop";'), HOP],
    ['a qualified alias exported directly in another file', VIA_HOP, refused('import { strata } from "./hop";'), { ...HOP, 'src/plugin/hop.d.ts': 'import * as ns from "./probe";\nexport import strata = ns.P;\n' }],
    ['the same hop without the type keyword', VIA_HOP, refused('import { strata } from "./hop";'), { ...HOP, 'src/plugin/probe.d.ts': 'export * from "./p";\n' }],
    ['the hop with the class declared global in this file', VIA_HOP + 'declare global { class P {} }\n', refused('import { strata } from "./hop";', 'declare global { class P {} }'), { ...HOP, 'src/plugin/p.d.ts': 'export { P };\n' }],
    ['the same with the qualified alias exported directly in the other file', VIA_HOP + 'declare global { class P {} }\n', refused('import { strata } from "./hop";', 'declare global { class P {} }'), { ...HOP, 'src/plugin/p.d.ts': 'export { P };\n', 'src/plugin/hop.d.ts': 'import * as ns from "./probe";\nexport import strata = ns.P;\n' }],
    ['the hop through an ordinary star, with the class declared global in this file', VIA_HOP + 'declare global { class P {} }\n', refused('import { strata } from "./hop";', 'declare global { class P {} }'), { ...HOP, 'src/plugin/probe.d.ts': 'export * from "./p";\n', 'src/plugin/p.d.ts': 'export { P };\n' }],
    ['the direct form through an ordinary star, with the class declared global in this file', VIA_HOP + 'declare global { class P {} }\n', refused('import { strata } from "./hop";', 'declare global { class P {} }'), { ...HOP, 'src/plugin/probe.d.ts': 'export * from "./p";\n', 'src/plugin/p.d.ts': 'export { P };\n', 'src/plugin/hop.d.ts': 'import * as ns from "./probe";\nexport import strata = ns.P;\n' }],
    ['an unrelated star beside the hop', VIA_HOP + 'export * from "./empty";\n', refused('import { strata } from "./hop";', 'export * from "./empty";'), { ...HOP, 'src/plugin/empty.d.ts': 'export const e: number;\n' }],
    ['an unrelated star beside the hop, from an empty module', VIA_HOP + 'export * from "./empty";\n', refused('import { strata } from "./hop";', 'export * from "./empty";'), { ...HOP, 'src/plugin/empty.d.ts': 'export {};\n' }],
    ['a value declared without export in a file with an import and no export statement, which it exports', 'import type { Opt } from "./p";\nexport declare function strata(x?: Opt): void;\ndeclare const more: number;\n', { mismatch: extra('more') }, { 'src/plugin/p.d.ts': 'export interface Opt {}\n' }],
    ['a namespace declared without export in such a file, which it exports', 'import type { Opt } from "./p";\n' + FN + 'declare namespace extra { export const x: number }\n', { mismatch: extra('extra') }, { 'src/plugin/p.d.ts': 'export interface Opt {}\n' }],
    ['an enum declared without export in such a file, which it exports', 'import type { Opt } from "./p";\n' + FN + 'declare const enum more { A }\n', { mismatch: extra('more') }, { 'src/plugin/p.d.ts': 'export interface Opt {}\n' }],
    ['a declaration file with no import or export, a global script', 'declare function strata(): void;\n', { refused: [SCRIPT] }],
    ['a local value sharing its name with an imported type, exported in shorthand', 'import type { Opt as more } from "./p";\n' + FN + 'declare const more: number;\nexport { more };\n', { mismatch: extra('more') }, { 'src/plugin/p.d.ts': 'export interface Opt { n: number }\n' }],
    ['the same, exported directly', 'import type { Opt as more } from "./p";\n' + FN + 'export declare const more: number;\n', { mismatch: extra('more') }, { 'src/plugin/p.d.ts': 'export interface Opt { n: number }\n' }],
    ['a local value sharing its name with an imported type, exported under a new name', 'import type { Opt as more } from "./p";\n' + FN + 'declare const more: number;\nexport { more as again };\n', { mismatch: extra('again') }, { 'src/plugin/p.d.ts': 'export interface Opt { n: number }\n' }],
    ['a local value declared after the export list that names it, renamed', FN + 'export { more as again };\ndeclare const more: number;\n', { mismatch: extra('again') }],
    ['the same in shorthand', FN + 'export { more };\ndeclare const more: number;\n', { mismatch: extra('more') }],
    ['the same with an imported interface sharing the name', 'import type { Opt as more } from "./p";\n' + FN + 'export { more as again };\ndeclare const more: number;\n', { mismatch: extra('again') }, { 'src/plugin/p.d.ts': 'export interface Opt { n: number }\n' }],
    ['a destructured value exported by a list', FN + 'declare const { more }: { more: number };\nexport { more };\n', refused('declare const { more }: { more: number };')],
    ['a nested binding exported by a list', FN + 'declare const { a: { b } }: { a: { b: number } };\nexport { b as again };\n', refused('declare const { a: { b } }: { a: { b: number } };')],
    ['a local value declared before the export list that names it, in shorthand', FN + 'declare const more: number;\nexport { more };\n', { mismatch: extra('more') }],
    ['the same renamed, declared before the list', FN + 'declare const more: number;\nexport { more as again };\n', { mismatch: extra('again') }],
    ['a local value named by a list that comes first, in shorthand, with an imported interface', 'import type { Opt as more } from "./p";\n' + FN + 'export { more };\ndeclare const more: number;\n', { mismatch: extra('more') }, { 'src/plugin/p.d.ts': 'export interface Opt { n: number }\n' }],
    ['a pattern-bound name merged with a namespace of types, named by a list', 'export { f as strata };\ndeclare const { f }: { f: () => void };\ndeclare namespace f { interface T {} }\n', refused('declare const { f }: { f: () => void };')],
    ['a pattern-bound name beside a plain declaration of the same name, named by a list', 'export { f as strata };\ndeclare var f: () => void;\ndeclare var { f }: { f: () => void };\n', refused('declare var { f }: { f: () => void };')],
    ['two patterns binding one name, named by a list', 'export { f as strata };\ndeclare var { f }: { f: number };\ndeclare var [f]: [number];\n', refused('declare var { f }: { f: number };', 'declare var [f]: [number];')],
    ['a directly exported statement binding two patterns', 'export declare var { a }: { a: number }, [b]: [number];\n' + FN, refused('export declare var { a }: { a: number }, [b]: [number];')],
    ['a default export of the function', 'export default function strata(): void;\n', refused('export default function strata(): void;')],
    ['a default export beside the function', FN + 'export default class {}\n', refused('export default class {}')],
    ['a namespace export', FN + 'export as namespace Lib;\n', refused('export as namespace Lib;')],
    ['a global augmentation', FN + 'declare global { const x: number }\n', refused('declare global { const x: number }')],
    ['a module augmentation in this file', FN + 'declare module "./index.js" { export const extra: number }\n', refused('declare module "./index.js" { export const extra: number }')],
    ['a module augmentation in a file this one loads', 'import type { Opt } from "./aug";\nexport declare function strata(x?: Opt): void;\n', { refused: [AUGMENT] }, { 'src/plugin/aug.d.ts': 'export interface Opt {}\ndeclare module "./index.js" { export const more: number }\n' }],
    ['a value declaration without export in a file without an import or export statement, which it exports', FN + 'declare const more: number;\n', { mismatch: extra('more') }],
    ['a namespace without export in such a file, which it exports', FN + 'declare namespace extra { export const x: number }\n', { mismatch: extra('extra') }],
    ['a destructured export beside the function', FN + 'export declare const { a, b }: { a: number; b: number };\n', refused('export declare const { a, b }: { a: number; b: number };')],
    ['a destructured export as the function', 'export declare const { strata }: { strata: () => void };\n', refused('export declare const { strata }: { strata: () => void };')],
    ['a long statement, refused whole', FN + 'import { ' + 'n'.repeat(75) + '_name } from "./probe";\n', refused('import { ' + 'n'.repeat(75) + '_name } from "./probe";'), { 'src/plugin/probe.ts': CLASS }],
    ['a type-only export under a global name, the function absent', 'interface fetch { a: 1 }\nexport { fetch as strata };\n', { mismatch: MISSING }],
    ['a value alias of the value under a prototype name', FN + 'export { strata as toString };\n', { mismatch: extra('toString') }],
    ['a name that is both a type and a value, exported again', FN + 'export type strata = string;\nexport { strata as extra };\n', { mismatch: extra('extra') }],
    ['a value whose target cannot be resolved', 'import { missing } from "./nowhere";\nexport { missing as strata };\n', refused('import { missing } from "./nowhere";')],
    ['a re-export from another module', 'export { StrataOptions as extra } from "./other";\n', refused('export { StrataOptions as extra } from "./other";')],
    ['an export assignment', 'declare const strata: () => void;\nexport = strata;\n', refused('export = strata;')],
    ['a namespace import', 'import * as ns from "./probe";\n', refused('import * as ns from "./probe";'), { 'src/plugin/probe.ts': CLASS }],
    ['a side-effect import', FN + 'import "@nevrlabs/strata/css";\n', refused('import "@nevrlabs/strata/css";')],
  ];
  for (const [what, text, expected, files] of negatives) {
    const found = declarationProblems(text, ['strata'], files);
    if (!accepts(found, expected)) fail(`types: rule 6 no longer refuses ${what}: ${found.join('; ') || 'no problem'}`);
  }
  // The matcher itself, on results it must refuse: a wrong, absent, longer or split name, and a mismatch beside a refusal.
  for (const [what, found, expected] of [
    ['a refusal naming another export', [REFUSAL + 'import { strata2 } from "./hop";'], refused('import { strata } from "./hop";')],
    ['a refusal naming no export', [REFUSAL + 'import {  } from "./hop";'], refused('import { strata } from "./hop";')],
    ['a refusal naming a longer export', [REFUSAL + 'import { strataπ } from "./hop";'], refused('import { strata } from "./hop";')],
    ['a name split across two refusals', [REFUSAL + 'import { strata ', REFUSAL + '} from "./hop";'], refused('import { strata } from "./hop";')],
    ['the name itself split across two refusals', [REFUSAL + 'import { stra', REFUSAL + 'ta } from "./hop";'], refused('import { strata } from "./hop";')],
    ['one of two required refusals', [REFUSAL + 'declare global { class P {} }'], refused('import { strata } from "./hop";', 'declare global { class P {} }')],
    ['a mismatch beside a refusal', [REFUSAL + 'export * from "./other";', MISSING], { mismatch: MISSING }],
    ['a mismatch naming another export', [extra('extra2')], { mismatch: extra('extra') }],
    ['a mismatch naming more than the export', ['(the module exports strata that the declaration does not; the declaration names extra the module does not export)'], { mismatch: MISSING }],
  ]) {
    if (accepts(found, expected)) fail(`types: the matcher accepts ${what}`);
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
    ['a value under a global name as the function', 'export {};\ndeclare function fetch(): void;\nexport { fetch as strata };\n'],
    ['a value exported under a quoted name', 'export {};\ndeclare function impl(): void;\nexport { impl as "strata" };\n'],
    ['the shipped shape: a type import, an interface, the function', 'import type { StarlightPlugin } from "@astrojs/starlight/types";\nexport interface StrataOptions { levels?: string[] }\nexport function strata(options?: StrataOptions): StarlightPlugin;\n'],
    ['a local type that is not exported', FN + 'interface Local { a: 1 }\ntype Alias = Local;\n'],
    ['an empty export marker', 'export {};\n' + FN],
    ['a local class under the function name', 'export {};\ndeclare class P {}\nexport { P as strata };\n'],
    ['a local value in a file with an export marker', 'export {};\ndeclare const local: number;\n' + FN],
    ['a local value in a file with an export statement and an import', 'export {};\nimport type { Q } from "./q";\n' + FN + 'declare const local: number;\n', { 'src/plugin/q.d.ts': 'export type Q = 1;\n' }],
    ['the function declared without export in a file with an import and no export statement', 'import type { Opt } from "./p";\ndeclare function strata(x?: Opt): void;\n', { 'src/plugin/p.d.ts': 'export interface Opt {}\n' }],
    ['a local function sharing its name with an imported type, exported as the function', 'import type { Opt as more } from "./p";\ndeclare function more(): void;\nexport { more as strata };\n', { 'src/plugin/p.d.ts': 'export interface Opt { n: number }\n' }],
    ['a local function declared after the export list that names it', 'export { more as strata };\ndeclare function more(): void;\n', {}],
    ['a local function declared before the export list that names it', 'declare function more(): void;\nexport { more as strata };\n', {}],
    ['a local function named by a list that comes first, with an imported interface', 'import type { Opt as more } from "./p";\nexport { more as strata };\ndeclare function more(): void;\n', { 'src/plugin/p.d.ts': 'export interface Opt { n: number }\n' }],
    ['a type-only element over a pattern-bound name', 'export {};\ndeclare const { more }: { more: number };\nexport { type more };\n' + FN, {}],
    ['a type-only list over a pattern-bound name', 'export type { more };\ndeclare const { more }: { more: number };\n' + FN, {}],
    ['a private destructured value', 'export {};\n' + FN + 'declare const { a, b }: { a: number; b: number };\n', {}],
    ['a private nested and defaulted destructured value', 'export {};\n' + FN + 'declare const { a: { b = 1 }, ...rest }: { a: { b?: number }; rest: number };\n', {}],
    ['an imported type alone, exported in shorthand, is not a value', 'import type { Opt as more } from "./p";\nexport { more };\n' + FN, { 'src/plugin/p.d.ts': 'export interface Opt { n: number }\n' }],
    ['a type-only import exported in shorthand under its own name', 'import type { P } from "./probe";\nexport { P };\n' + FN, { 'src/plugin/probe.ts': 'export type P = 1;\n' }],
    ['the function re-imported as a type and exported in shorthand under a second name', FN + 'import type { strata as more } from "./index.js";\nexport { more };\n'],
    ['a local enum under the function name', 'export declare enum strata { A }\n'],
    ['an exported namespace with a value under the function name', 'export namespace strata { export const x: number }\n'],
    ['the function re-imported as a type and exported under a second name', FN + 'import type { strata as T } from "./index.js";\nexport { T as more };\n'],
    ['a type-only default import re-exported, which is not a value', FN + 'import type D from "./probe";\nexport { D };\n', { 'src/plugin/probe.ts': 'declare const D: number;\nexport default D;\n' }],
    ['a type-only default import exported as a type', FN + 'import type D from "./probe";\nexport type { D };\n', { 'src/plugin/probe.ts': 'declare const D: number;\nexport default D;\n' }],
    ['a type-only namespace import, used in a type', 'import type * as probe from "./probe";\nexport declare const strata: () => probe.P;\n', { 'src/plugin/probe.ts': 'export type P = { a: 1 };\n' }],
    ['an augmentation in a file nothing loads', FN, { 'src/plugin/aug.d.ts': 'declare module "./index.js" { export const more: number }\n' }],
    ['a type imported from a file that does not augment this one', 'import type { Opt } from "./opt";\n' + FN.replace('(): void', '(x?: Opt): void'), { 'src/plugin/opt.d.ts': 'export interface Opt { a: 1 }\n' }],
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
