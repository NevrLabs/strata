/**
 * R1 — design L14 as a check: every exported function of `src/store/registry/`
 * that issues SQL through `registryDb()` takes an `Operator` as its first
 * parameter. `registryDb()` and `openBunRegistry()` are the Reader-provider
 * openers (they return the handle), `translateConflict` is a pure helper and
 * `registryAudit` takes the handle as its first argument; none of them issues
 * SQL through the accessor, so the body scan skips them.
 *
 * The test pool bundles the tests and runs them from `/bundle` (no repository
 * tree to readdir), so each registry module's source is inlined with Vite's
 * `?raw`; the list is every file of `src/store/registry/*.ts`.
 */
import { describe, expect, it } from 'vitest';

import auditSource from '../../src/store/registry/audit.ts?raw';
import buildsSource from '../../src/store/registry/builds.ts?raw';
import cliCodesSource from '../../src/store/registry/cli-codes.ts?raw';
import bunRegistrySource from '../../src/store/registry/bun-registry.ts?raw';
import bunSiteSource from '../../src/store/registry/bun-site.ts?raw';
import dbSource from '../../src/store/registry/db.ts?raw';
import deploysSource from '../../src/store/registry/deploys.ts?raw';
import indexSource from '../../src/store/registry/index.ts?raw';
import operatorsSource from '../../src/store/registry/operators.ts?raw';
import projectsSource from '../../src/store/registry/projects.ts?raw';
import provisionSource from '../../src/store/registry/provision.ts?raw';
import secretsSource from '../../src/store/registry/secrets.ts?raw';
import sitesSource from '../../src/store/registry/sites.ts?raw';
import sourcesSource from '../../src/store/registry/sources.ts?raw';
import typesSource from '../../src/store/registry/types.ts?raw';

const SOURCES: [string, string][] = [
  ['audit.ts', auditSource],
  ['builds.ts', buildsSource],
  ['cli-codes.ts', cliCodesSource],
  ['bun-registry.ts', bunRegistrySource],
  ['bun-site.ts', bunSiteSource],
  ['db.ts', dbSource],
  ['deploys.ts', deploysSource],
  ['index.ts', indexSource],
  ['operators.ts', operatorsSource],
  ['projects.ts', projectsSource],
  ['provision.ts', provisionSource],
  ['secrets.ts', secretsSource],
  ['sites.ts', sitesSource],
  ['sources.ts', sourcesSource],
  ['types.ts', typesSource],
];

interface ExportedFunction {
  name: string;
  params: string;
  body: string;
}

/** The index of the bracket closing the one at `open`, skipping JS strings and comments. */
function closeIndex(text: string, open: number, opener: string, closer: string): number {
  let depth = 0;
  let i = open;
  while (i < text.length) {
    const char = text[i];
    if (char === "'" || char === '"' || char === '`') {
      i += 1;
      while (i < text.length && text[i] !== char) {
        if (text[i] === '\\') i += 1;
        i += 1;
      }
    } else if (char === '/' && text[i + 1] === '/') {
      const end = text.indexOf('\n', i);
      i = end === -1 ? text.length : end;
    } else if (char === '/' && text[i + 1] === '*') {
      const end = text.indexOf('*/', i + 2);
      i = end === -1 ? text.length : end + 1;
    } else if (char === opener) {
      depth += 1;
    } else if (char === closer) {
      depth -= 1;
      if (depth === 0) return i;
    }
    i += 1;
  }
  return -1;
}

function exportedFunctions(text: string): ExportedFunction[] {
  const found: ExportedFunction[] = [];
  const declaration = /export\s+(?:async\s+)?function\s+([A-Za-z0-9_$]+)\s*(?:<[^>]*>)?\s*\(/g;
  for (const match of text.matchAll(declaration)) {
    const paramsOpen = (match.index ?? 0) + match[0].length - 1;
    const paramsClose = closeIndex(text, paramsOpen, '(', ')');
    if (paramsClose === -1) continue;
    const bodyOpen = text.indexOf('{', paramsClose + 1);
    if (bodyOpen === -1) continue;
    const bodyClose = closeIndex(text, bodyOpen, '{', '}');
    if (bodyClose === -1) continue;
    found.push({
      name: match[1],
      params: text.slice(paramsOpen + 1, paramsClose),
      body: text.slice(bodyOpen + 1, bodyClose),
    });
  }
  return found;
}

function firstParam(params: string): { name: string; type: string } {
  let depth = 0;
  let end = params.length;
  for (let i = 0; i < params.length; i += 1) {
    const char = params[i];
    if (char === '(' || char === '<' || char === '[' || char === '{') depth += 1;
    else if (char === ')' || char === ']' || char === '}') depth -= 1;
    else if (char === '>' && params[i - 1] !== '=') depth -= 1;
    else if (char === ',' && depth === 0) {
      end = i;
      break;
    }
  }
  const first = params.slice(0, end).trim();
  const colon = first.indexOf(':');
  if (colon === -1) return { name: first, type: '' };
  return {
    name: first.slice(0, colon).trim(),
    type: first.slice(colon + 1).split('=')[0].trim(),
  };
}

describe('src/store/registry signatures (L14)', () => {
  it('every exported function that calls registryDb() takes (operator: Operator) first', () => {
    const violations: string[] = [];
    let checked = 0;
    for (const [file, text] of SOURCES) {
      for (const fn of exportedFunctions(text)) {
        if (!/\bregistryDb\s*\(/.test(fn.body)) continue;
        checked += 1;
        const param = firstParam(fn.params);
        // `_operator` is the repo's unused-parameter spelling (eslint argsIgnorePattern '^_').
        if ((param.name !== 'operator' && param.name !== '_operator') || param.type !== 'Operator') {
          violations.push(`${file}: ${fn.name} takes (${param.name}: ${param.type || 'untyped'})`);
        }
      }
    }
    expect(checked).toBeGreaterThan(10);
    expect(violations).toEqual([]);
  });
});
