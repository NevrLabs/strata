#!/usr/bin/env node
/**
 * `src/plugin/index.d.ts`, generated from `src/plugin/index.js` (design v0.7
 * §2.8).
 *
 * The implementation is JavaScript with JSDoc, so the declaration a TypeScript
 * consumer resolves is the compiler's own emit for that one file: its JSDoc and
 * its signatures, and nothing of the modules it imports. `--write` rewrites the
 * declaration; `--check`, the default, compares it with the committed file byte
 * for byte and exits 1 on drift. `scripts/guards.mjs` runs the same comparison.
 */
import { readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

import ts from 'typescript';

const ROOT = resolve(import.meta.dirname, '..');
const IMPLEMENTATION = join(ROOT, 'src/plugin/index.js');
const DECLARATION = join(ROOT, 'src/plugin/index.d.ts');

/**
 * The root project's options, plus declaration emit for the one file: the
 * implementation's JSDoc is what the compiler reads, so `checkJs` is on and a
 * bad tag is a generation failure rather than a silent `any`.
 *
 * @returns {ts.CompilerOptions}
 */
function compilerOptions() {
  const parsed = ts.getParsedCommandLineOfConfigFile(
    join(ROOT, 'tsconfig.json'),
    {},
    {
      ...ts.sys,
      onUnRecoverableConfigFileDiagnostic: (diagnostic) => {
        throw new Error(ts.flattenDiagnosticMessageText(diagnostic.messageText, '\n'));
      },
    },
  );
  if (parsed === undefined) throw new Error('tsconfig.json could not be read');
  return {
    ...parsed.options,
    allowJs: true,
    checkJs: true,
    declaration: true,
    emitDeclarationOnly: true,
    noEmit: false,
    noEmitOnError: false,
  };
}

/**
 * The declaration text the compiler emits for `src/plugin/index.js`. Throws
 * with the file's own diagnostics when the implementation does not declare
 * cleanly, so a rename or a bad JSDoc tag cannot pass as an `any`.
 *
 * @returns {string}
 */
export function generateDeclaration() {
  const program = ts.createProgram({ rootNames: [IMPLEMENTATION], options: compilerOptions() });
  const source = program.getSourceFile(IMPLEMENTATION);
  if (source === undefined) throw new Error(`cannot read ${IMPLEMENTATION}`);

  /** @type {Map<string, string>} */
  const emitted = new Map();
  const result = program.emit(source, (fileName, text) => void emitted.set(resolve(fileName), text), undefined, true);
  const diagnostics = [...ts.getPreEmitDiagnostics(program), ...result.diagnostics]
    .filter((diagnostic) => diagnostic.file !== undefined && resolve(diagnostic.file.fileName) === IMPLEMENTATION)
    .map((diagnostic) => {
      const file = diagnostic.file;
      const { line } = file.getLineAndCharacterOfPosition(diagnostic.start ?? 0);
      return `${file.fileName}:${line + 1}: ${ts.flattenDiagnosticMessageText(diagnostic.messageText, '\n')}`;
    });
  if (diagnostics.length > 0) throw new Error(`the implementation does not declare cleanly:\n${diagnostics.join('\n')}`);

  const text = emitted.get(DECLARATION);
  if (text === undefined) {
    throw new Error(`the compiler emitted no declaration for ${IMPLEMENTATION} (it wrote ${[...emitted.keys()].join(', ') || 'nothing'})`);
  }
  return text;
}

/**
 * `null` when the two are the same bytes, otherwise the first line where they
 * differ — generated is what the compiler emits, committed the file as read (a
 * Buffer, so a byte the UTF-8 decoder would forgive is still a difference). Only
 * the message decodes them.
 *
 * @param {string} generated
 * @param {Buffer|string} committed
 * @returns {string|null}
 */
export function declarationDrift(generated, committed) {
  const wantBytes = Buffer.from(generated);
  const haveBytes = Buffer.isBuffer(committed) ? committed : Buffer.from(committed);
  if (wantBytes.equals(haveBytes)) return null;
  const want = generated.split('\n');
  const have = haveBytes.toString('utf8').split('\n');
  const differ = want.findIndex((line, index) => line !== have[index]);
  if (differ === -1 && have.length <= want.length) {
    return 'the bytes differ where the decoded text does not (an invalid or replaced UTF-8 sequence)';
  }
  const at = differ === -1 ? want.length : differ;
  return `first difference at line ${at + 1}:\n- ${have[at] ?? '(end of file)'}\n+ ${want[at] ?? '(end of file)'}`;
}

const invoked = process.argv[1] === undefined ? undefined : realpathSync(process.argv[1]);
if (invoked !== undefined && invoked === realpathSync(fileURLToPath(import.meta.url))) {
  const write = process.argv.includes('--write');
  if (write && process.argv.includes('--check')) {
    console.error('declaration: --write and --check are exclusive');
    process.exit(2);
  }
  try {
    const generated = generateDeclaration();
    if (write) {
      writeFileSync(DECLARATION, generated);
      console.log(`declaration: wrote ${DECLARATION}`);
    } else {
      const drift = declarationDrift(generated, readFileSync(DECLARATION));
      if (drift !== null) {
        console.error(`declaration: ${DECLARATION} is not what ${IMPLEMENTATION} generates — run node scripts/declaration.mjs --write\n${drift}`);
        process.exit(1);
      }
      console.log('declaration: ok');
    }
  } catch (error) {
    console.error(`declaration: ${error.message}`);
    process.exit(1);
  }
}
