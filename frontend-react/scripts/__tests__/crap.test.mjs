import { afterEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { parseForESLint } from '@typescript-eslint/parser';

import {
  analyzeFunctions,
  analyzeSource,
  collectSourceFiles,
  computeStatementCoverage,
  crap,
  matchFunctions,
  run,
} from '../crap.mjs';

const parse = (code) => parseForESLint(code, { filePath: 'sample.ts' }).ast;

describe('CRAP formula (crap4java spec, section 10)', () => {
  it.each([
    [1, 1, 1],
    [3, 1, 3],
    [3, 0.5, 4.125],
    [3, 0, 12],
    [10, 0, 110],
    [10, 1, 10],
  ])('C=%s coverage=%s -> CRAP=%s', (complexity, coverage, expected) => {
    expect(crap(complexity, coverage)).toBeCloseTo(expected, 10);
  });
});

describe('cyclomatic complexity', () => {
  it('counts a straight-line function as 1', () => {
    const fns = analyzeFunctions(parse('const f = (x: number) => x * 2;'));
    expect(fns).toHaveLength(1);
    expect(fns[0].complexity).toBe(1);
  });

  it('counts each decision point once', () => {
    const code = `
const f = (a: number, b: number) => {
  if (a) { return 1; }
  for (let i = 0; i < b; i++) { }
  while (a) { }
  return a && b;
};
`;
    expect(analyzeFunctions(parse(code))[0].complexity).toBe(5);
  });

  it('names declared functions and marks anonymous ones', () => {
    const fns = analyzeFunctions(parse('function greet(name: string) { return name; }'));
    expect(fns[0].name).toBe('greet');
    expect(fns[0].isAnon).toBe(false);

    const anon = analyzeFunctions(parse('const f = () => 1;'));
    expect(anon[0].isAnon).toBe(true);
  });

  it('excludes nested function decisions from the parent count', () => {
    const code = `const outer = (x: number) => {
  const inner = (y: number) => {
    if (y) { return 1; }
    return 2;
  };
  return inner(x);
};`;
    const fns = analyzeFunctions(parse(code));
    const outer = fns.find((f) => f.line === 1);
    const inner = fns.find((f) => f.line === 2);
    expect(outer.complexity).toBe(1);
    expect(inner.complexity).toBe(2);
  });
});

describe('per-function statement coverage', () => {
  // outer@1-9 owns the declaration statement (line 2, before inner starts)
  // and `return inner()` (line 8); inner@2-7 owns its three body statements.
  const source = `const outer = (x: number) => {
  const inner = () => {
    if (x > 1) {
      return 1;
    }
    return 0;
  };
  return inner();
};`;

  const entry = {
    fnMap: {
      '0': {
        name: '(anonymous_0)',
        line: 1,
        loc: { start: { line: 1, column: 15 }, end: { line: 9, column: 1 } },
      },
      '1': {
        name: '(anonymous_1)',
        line: 2,
        loc: { start: { line: 2, column: 16 }, end: { line: 7, column: 3 } },
      },
    },
    statementMap: {
      '0': { start: { line: 2, column: 2 } },
      '1': { start: { line: 3, column: 4 } },
      '2': { start: { line: 4, column: 6 } },
      '3': { start: { line: 6, column: 4 } },
      '4': { start: { line: 8, column: 2 } },
    },
    s: { '0': 1, '1': 1, '2': 1, '3': 0, '4': 1 },
    f: { '0': 1, '1': 1 },
  };

  it('assigns statements to the innermost containing function', () => {
    const { metas, stats } = computeStatementCoverage(entry);
    expect(stats.get(metas[0].id)).toEqual({ total: 2, covered: 2 }); // outer's own statements
    expect(stats.get(metas[1].id)).toEqual({ total: 3, covered: 2 }); // inner's body only
  });

  it('reports each function its own instruction share, not the file-wide one', () => {
    const rows = analyzeSource(source, entry, 'sample.ts');
    const outer = rows.find((r) => r.line === 1);
    const inner = rows.find((r) => r.line === 2);
    expect(outer.coverage).toBe(1);
    expect(inner.coverage).toBeCloseTo(2 / 3, 10);
    // CRAP reflects the per-function coverage: C=2, cov=2/3 -> 4*(1/3)^3 + 2
    expect(inner.crap).toBeCloseTo(4 / 27 + 2, 10);
  });

  it('falls back to the call counter only for functions without own statements', () => {
    const emptyEntry = {
      fnMap: {
        '0': {
          name: '(anonymous_0)',
          line: 1,
          loc: { start: { line: 1, column: 10 }, end: { line: 1, column: 20 } },
        },
      },
      statementMap: {},
      s: {},
      f: { '0': 1 },
    };
    const rows = analyzeSource('const f = (x: number) => x;', emptyEntry, 'sample.ts');
    expect(rows[0].coverage).toBe(1);

    emptyEntry.f = { '0': 0 };
    const uncalled = analyzeSource('const f = (x: number) => x;', emptyEntry, 'sample.ts');
    expect(uncalled[0].coverage).toBe(0);
  });
});

describe('function matching', () => {
  it('never assigns one coverage entry to two functions', () => {
    const functions = [
      { name: '(anonymous)', line: 1, complexity: 1, isAnon: true },
      { name: '(anonymous)', line: 2, complexity: 1, isAnon: true },
    ];
    const metas = [
      { id: '0', name: '(anonymous_0)', line: 1 },
      { id: '1', name: '(anonymous_1)', line: 2 },
    ];
    expect(matchFunctions(functions, metas)).toEqual(['0', '1']);
  });

  it('matches a memo-wrapped named function even when istanbul shifts its line', () => {
    const source = `const Widget = memo(function Widget(props: Props) {
  const onClick = useCallback(() => {
    if (props.flag) { props.doIt(); }
  }, []);
  return onClick;
});`;
    const entry = {
      fnMap: {
        '0': {
          name: 'Widget',
          line: 2, // istanbul reports the body start of the memo-wrapped function
          loc: { start: { line: 2, column: 1 }, end: { line: 6, column: 1 } },
        },
        '1': {
          name: '(anonymous_1)',
          line: 2,
          loc: { start: { line: 2, column: 22 }, end: { line: 4, column: 3 } },
        },
      },
      statementMap: {
        '0': { start: { line: 2, column: 2 } },
        '1': { start: { line: 3, column: 4 } },
      },
      s: { '0': 1, '1': 0 },
      f: { '0': 1, '1': 0 },
    };

    const rows = analyzeSource(source, entry, 'sample.ts');
    const widget = rows.find((r) => r.name === 'Widget');
    const handler = rows.find((r) => r.name === '(anonymous)' && r.line === 2);
    expect(widget?.matched).toBe(true);
    expect(widget?.coverage).toBe(1);
    expect(handler?.matched).toBe(true);
    expect(handler?.coverage).toBe(0);
  });

  it('marks functions without a coverage entry as N/A scored at 0%', () => {
    const rows = analyzeSource('const f = (x: number) => x;', null, 'sample.ts');
    expect(rows[0].coverage).toBeNull();
    expect(rows[0].matched).toBe(false);
    // C=1, coverage 0% -> 1 * 1 + 1 = 2
    expect(rows[0].crap).toBe(2);

    const complex = analyzeSource('const f = (x: number) => { if (x) return 1; return 0; };', null, 'sample.ts');
    expect(complex[0].crap).toBe(6); // C=2, coverage 0 -> 4 + 2
  });
});

describe('source file collection', () => {
  it('includes every categories source and excludes tests', () => {
    const files = collectSourceFiles(process.cwd());
    expect(files.some((f) => f.endsWith('components/CategoryTreeView.tsx'))).toBe(true);
    expect(files.some((f) => f.endsWith('utils/category-utils.ts'))).toBe(true);
    expect(files.some((f) => f.includes('.test.'))).toBe(false);
    expect(files.some((f) => f.includes('__tests__'))).toBe(false);
  });
});

describe('run()', () => {
  let tmpRoot;

  afterEach(() => {
    vi.restoreAllMocks();
    if (tmpRoot) rmSync(tmpRoot, { recursive: true, force: true });
  });

  function scaffold() {
    tmpRoot = mkdtempSync(join(tmpdir(), 'crap-test-'));
    const srcDir = join(tmpRoot, 'src', 'features', 'categories');
    mkdirSync(srcDir, { recursive: true });
    const filePath = join(srcDir, 'leaf.ts');
    writeFileSync(filePath, 'export const leaf = (x: number) => { if (x > 1) return x; return 0; };\n');

    const coverageDir = join(tmpRoot, 'coverage');
    mkdirSync(coverageDir);
    writeFileSync(
      join(coverageDir, 'coverage-final.json'),
      JSON.stringify({
        [filePath]: {
          fnMap: {
            '0': {
              name: '(anonymous_0)',
              line: 1,
              loc: { start: { line: 1, column: 19 }, end: { line: 1, column: 70 } },
            },
          },
          statementMap: {
            '0': { start: { line: 1, column: 30 } },
            '1': { start: { line: 1, column: 50 } },
          },
          s: { '0': 1, '1': 0 },
          f: { '0': 1 },
        },
      }),
    );
    return tmpRoot;
  }

  it('exits 0 without --strict even when functions exceed the threshold', () => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    const root = scaffold();
    expect(run([], root)).toBe(0);
  });

  it('exits 1 with --strict when a measured function exceeds the threshold', () => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    const root = scaffold();
    // C=2, coverage 50% -> 4 * 0.125 + 2 = 2.5; raise the bar below it
    expect(run(['--strict', '--threshold=2'], root)).toBe(1);
    expect(run(['--strict', '--threshold=3'], root)).toBe(0);
  });

  it('exits 1 when coverage-final.json is missing', () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    tmpRoot = mkdtempSync(join(tmpdir(), 'crap-test-'));
    expect(run([], tmpRoot)).toBe(1);
  });

  it('reports uncovered source files instead of dropping them', () => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    const root = scaffold();
    // Add a second source file that has no coverage entry at all
    const orphanPath = join(root, 'src', 'features', 'categories', 'orphan.ts');
    writeFileSync(orphanPath, 'export const orphan = () => 1;\n');
    run([], root);
    const logged = vi.mocked(console.log).mock.calls.map((c) => String(c[0])).join('\n');
    expect(logged).toContain('orphan.ts');
    expect(logged).toContain('coverage N/A');
  });
});
