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
  parseScope,
  parseThreshold,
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

  it('assigns the statement at a nested function’s end to the outer function', () => {
    // V8 positions for this one-line source. Column 110 starts the outer return.
    const code = 'export function outer() { const unused = (n: number) => { if(n===1) return 1; if(n===2) return 2; return 3 }; return 4 }';
    const point = (column) => ({ line: 1, column });
    const sample = {
      fnMap: {
        0: { name: 'outer', loc: { start: point(24), end: point(null) } },
        1: { name: '(anonymous_1)', loc: { start: point(56), end: point(110) } },
      },
      statementMap: [32, 58, 68, 78, 88, 98, 110].map((column) => ({ start: point(column) })),
      s: { 0: 1, 1: 0, 2: 0, 3: 0, 4: 0, 5: 0, 6: 1 },
      f: { 0: 1, 1: 0 },
    };

    const { stats } = computeStatementCoverage(sample);
    expect(stats.get('0')).toEqual({ total: 2, covered: 2 });
    expect(stats.get('1')).toEqual({ total: 5, covered: 0 });
    const rows = analyzeSource(code, sample, 'sample.ts');
    expect(rows.find((r) => r.name === 'outer')).toMatchObject({ coverage: 1 });
    expect(rows.find((r) => r.matchedId === '1')).toMatchObject({
      complexity: 3,
      coverage: 0,
      crap: 12,
    });
  });

  it('does not credit a module initializer to a callback with a missing start column', () => {
    const code = 'export const callbacks = [(n: number) => {if(n===1) return 1; if(n===2) return 2; return 3}, (n: number) => 4]';
    const point = (column) => ({ line: 1, column });
    const sample = {
      fnMap: {
        0: { name: '(anonymous_0)', loc: { start: { line: 1 }, end: point(91) } },
        1: { name: '(anonymous_1)', loc: { start: point(108), end: point(109) } },
      },
      statementMap: [25, 42, 52, 62, 72, 82, 108].map((column) => ({ start: point(column) })),
      s: { 0: 1, 1: 0, 2: 0, 3: 0, 4: 0, 5: 0, 6: 1 },
      f: { 0: 0, 1: 1 },
    };

    const [first, second] = analyzeSource(code, sample, 'sample.ts');
    expect(first).toMatchObject({ matched: false, coverage: null, crap: 12 });
    expect(second).toMatchObject({ matchedId: '1', coverage: 1 });
  });

  it('keeps coverage before a later declaration with a missing body column', () => {
    const code = 'const f = () => 1; const g = () => 2;';
    const sample = {
      fnMap: {
        0: {
          name: 'f',
          decl: { start: { line: 1, column: 6 } },
          loc: { start: { line: 1, column: 16 }, end: { line: 1, column: 17 } },
        },
        1: {
          name: 'g',
          decl: { start: { line: 1, column: 25 } },
          loc: { start: { line: 1 }, end: { line: 1, column: 36 } },
        },
      },
      statementMap: { 0: { start: { line: 1, column: 16 } } },
      s: { 0: 1 },
      f: { 0: 1, 1: 0 },
    };
    const [first, second] = analyzeSource(code, sample, 'sample.ts');
    expect(first).toMatchObject({ matchedId: '0', coverage: 1 });
    expect(second.coverage).toBeNull();
  });

  it('does not report full outer coverage when a nested body start is ambiguous', () => {
    const code = [
      'function outer(n) {',
      '  if (n) return 1; const fn = () => 0;',
      '  return 2;',
      '}',
    ].join('\n');
    const sample = {
      fnMap: {
        0: { name: 'outer', loc: { start: { line: 1, column: 18 }, end: { line: 4, column: 1 } } },
        1: { name: '(anonymous_1)', loc: { start: { line: 2, column: 36 }, end: { line: 2, column: 37 } } },
      },
      statementMap: [
        ...[2, 9, 25, 36].map((column) => ({ start: { line: 2, column } })),
        { start: { line: 3, column: 2 } },
      ],
      s: { 0: 1, 1: 0, 2: 1, 3: 0, 4: 1 },
      f: { 0: 1, 1: 0 },
    };
    const outer = () => analyzeSource(code, sample, 'sample.ts').find((r) => r.name === 'outer');
    expect(outer().coverage).toBe(0.75);
    delete sample.fnMap[1].loc.start.column;
    expect(outer().coverage).toBeNull();
  });

  it.each([
    ['function missing() { return 1 }', 'other'],
    ['export const f = () => 1;', '(anonymous_1)'],
  ])('ignores a disjoint record on the next line for %s', (code, name) => {
    const sample = {
      fnMap: {
        0: {
          name,
          loc: { start: { line: 2, column: 17 }, end: { line: 2, column: 30 } },
        },
      },
      f: { 0: 1 },
    };
    const [row] = analyzeSource(code, sample, 'sample.ts');
    expect(row).toMatchObject({ matched: false, matchedId: null, coverage: null });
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

  it('matches duplicate names disambiguated by istanbul with numeric suffixes', () => {
    // Real V8->Istanbul format (verified with the installed converter):
    // duplicate function names in one file are reported as same, same_2, ...
    // The second `same` must not get a false N/A while counters exist.
    const source = `export function same(a: number): number {
  return a + 1;
}

export function wrap(): number {
  function same(b: number): number {
    return b + 2;
  }
  return same(1);
}`;
    const entry = {
      fnMap: {
        '0': {
          name: 'same',
          line: 1,
          loc: { start: { line: 1, column: 24 }, end: { line: 3, column: 1 } },
        },
        '1': {
          name: 'wrap',
          line: 5,
          loc: { start: { line: 5, column: 22 }, end: { line: 10, column: 1 } },
        },
        '2': {
          name: 'same_2',
          line: 6,
          loc: { start: { line: 6, column: 26 }, end: { line: 8, column: 3 } },
        },
      },
      statementMap: {
        '0': { start: { line: 2, column: 2 } },
        '1': { start: { line: 7, column: 5 } },
        '2': { start: { line: 9, column: 3 } },
      },
      s: { '0': 1, '1': 0, '2': 1 },
      f: { '0': 1, '1': 1, '2': 0 },
    };

    const rows = analyzeSource(source, entry, 'sample.ts');
    const outer = rows.find((r) => r.name === 'same' && r.line === 1);
    const inner = rows.find((r) => r.name === 'same' && r.line === 6);
    const wrapFn = rows.find((r) => r.name === 'wrap');

    expect(outer?.matched).toBe(true);
    expect(outer?.coverage).toBe(1);
    // The suffixed entry belongs to the second `same` and measures 0%
    expect(inner?.matched).toBe(true);
    expect(inner?.coverage).toBe(0);
    expect(wrapFn?.matched).toBe(true);
  });

  it('does not confuse a real same_2 name with a suffixed duplicate', () => {
    const functions = [
      { name: 'same', line: 1, complexity: 1, isAnon: false },
      { name: 'same_2', line: 5, complexity: 1, isAnon: false },
    ];
    const metas = [
      { id: '0', name: 'same', line: 1 },
      { id: '1', name: 'same_2', line: 5 },
    ];
    expect(matchFunctions(functions, metas)).toEqual(['0', '1']);
  });

  it('matches adjacent anonymous functions on one line positionally', () => {
    const source = 'const result = [1, 2].map((x) => x + 1).filter((x) => x > 1);';
    const entry = {
      fnMap: {
        '0': {
          name: '(anonymous_0)',
          line: 1,
          loc: { start: { line: 1, column: 22 }, end: { line: 1, column: 33 } },
        },
        '1': {
          name: '(anonymous_1)',
          line: 1,
          loc: { start: { line: 1, column: 42 }, end: { line: 1, column: 53 } },
        },
      },
      statementMap: {},
      s: {},
      f: { '0': 1, '1': 0 },
    };

    const rows = analyzeSource(source, entry, 'sample.ts');
    expect(rows).toHaveLength(2);
    // The parser visits the outer filter call before the inner map call.
    // Identify each callback by its actual source position.
    const functions = analyzeFunctions(parse(source));
    const mapIndex = functions.findIndex((fn) => fn.start.column === source.indexOf('(x) => x + 1'));
    const filterIndex = functions.findIndex((fn) => fn.start.column === source.indexOf('(x) => x > 1'));
    expect(rows[mapIndex]).toMatchObject({ matched: true, matchedId: '0', coverage: 1 });
    expect(rows[filterIndex]).toMatchObject({ matched: true, matchedId: '1', coverage: 0 });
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

// Fixtures below use the exact shape the installed converter emits
// (ast-v8-to-istanbul): `decl` is the declaration position, `loc` is the
// function BODY, and duplicate names in one file get numeric suffixes.
const pt = (line, column) => ({ line, column });
const stmt = (startLine, startColumn, endLine, endColumn) => ({
  start: pt(startLine, startColumn),
  end: pt(endLine, endColumn),
});
const record = (name, declLine, declColumn, bodyLine, bodyColumn, endLine, endColumn) => ({
  name,
  decl: { start: pt(declLine, declColumn), end: pt(declLine, endColumn) },
  loc: { start: pt(bodyLine, bodyColumn), end: pt(endLine, endColumn) },
  line: bodyLine,
});

// Captured from a real `vitest run --coverage` of this exact source:
//   export function same(n) { if (n) return 1; return 2 }   -> record 0, 3/3
//   export function wrapper() { function same(n) {...} }    -> records 1 and 2 (2/3)
//   export function same_2(n) {...}                         -> record 3, 0/5
//   export const demo = () => [() => 1, () => 2];           -> records 4, 5, 6
const DUPLICATE_SOURCE = `export function same(n: boolean) { if (n) return 1; return 2 }
export function wrapper() {
  function same(n: boolean) { if (n) return 3; return 4 }
  return same(true)
}
export function same_2(n: boolean) { if (n) return 5; if (!n) return 6; return 7 }
export const demo = () => [() => 1, () => 2];
`;

const duplicateEntry = () => ({
  fnMap: {
    '0': record('same', 1, 16, 1, 33, 1, null),
    '1': record('wrapper', 2, 16, 2, 26, 5, null),
    '2': record('same_2', 3, 11, 3, 28, 3, null),
    '3': record('same_2_2', 6, 16, 6, 35, 6, null),
    '4': record('(anonymous_4)', 7, 13, 7, 26, 7, null),
    '5': record('(anonymous_5)', 7, 26, 7, 33, 7, 34),
    '6': record('(anonymous_6)', 7, 33, 7, 42, 7, 43),
  },
  statementMap: {
    '0': stmt(1, 35, 1, 52),
    '1': stmt(1, 42, 1, 52),
    '2': stmt(1, 52, 1, 61),
    '3': stmt(3, 30, 3, 47),
    '4': stmt(3, 37, 3, 47),
    '5': stmt(3, 47, 3, 56),
    '6': stmt(4, 2, 4, null),
    '7': stmt(6, 37, 6, 54),
    '8': stmt(6, 44, 6, 54),
    '9': stmt(6, 54, 6, 72),
    '10': stmt(6, 62, 6, 72),
    '11': stmt(6, 72, 6, 81),
    '12': stmt(7, 13, 7, null),
    '13': stmt(7, 26, 7, null),
    '14': stmt(7, 33, 7, 34),
    '15': stmt(7, 42, 7, 43),
  },
  s: { 0: 2, 1: 1, 2: 1, 3: 1, 4: 1, 5: 0, 6: 1, 7: 0, 8: 0, 9: 0, 10: 0, 11: 0, 12: 1, 13: 1, 14: 0, 15: 1 },
  f: { 0: 2, 1: 1, 2: 1, 3: 0, 4: 1, 5: 0, 6: 1 },
});

describe('regression: duplicate and nested names bind to their own record', () => {
  it('binds both `same` functions and the real `same_2` to distinct records', () => {
    const rows = analyzeSource(DUPLICATE_SOURCE, duplicateEntry(), 'sample.ts');

    const outer = rows.find((r) => r.name === 'same' && r.line === 1);
    const inner = rows.find((r) => r.name === 'same' && r.line === 3);
    const real = rows.find((r) => r.name === 'same_2');

    // The upper `same` owns three executed instructions
    expect(outer).toMatchObject({ matchedId: '0', coverage: 1 });
    // The nested `same` is recorded as `same_2` and covers two of three
    expect(inner).toMatchObject({ matchedId: '2' });
    expect(inner.coverage).toBeCloseTo(2 / 3, 10);
    expect(inner.crap).toBeCloseTo(4 * (1 / 3) ** 3 + 2, 10);
    // The real `same_2` is recorded as `same_2_2` and is never executed
    expect(real).toMatchObject({ matchedId: '3', coverage: 0 });
    expect(real.crap).toBe(12); // C=3, coverage 0% -> 9 + 3
    // No function of this file is left unmeasured
    expect(rows.every((r) => r.coverage !== null)).toBe(true);
  });

  it('binds the same functions when fnMap records are reordered', () => {
    const original = analyzeSource(DUPLICATE_SOURCE, duplicateEntry(), 'sample.ts');
    const entry = duplicateEntry();
    const reversed = Object.fromEntries(Object.entries(entry.fnMap).reverse());

    const permuted = analyzeSource(DUPLICATE_SOURCE, { ...entry, fnMap: reversed }, 'sample.ts');

    const shape = (rows) =>
      rows.map((r) => `${r.name}@${r.line}:${r.matchedId}:${r.coverage}`).sort();
    expect(shape(permuted)).toEqual(shape(original));
  });

  it('reports the never-called arrow of a pair as measured 0%, not N/A', () => {
    const rows = analyzeSource(DUPLICATE_SOURCE, duplicateEntry(), 'sample.ts');
    const arrows = rows.filter((r) => r.line === 7);

    // AST order: the demo arrow, the first inner arrow, the second one
    expect(arrows.map((r) => r.matchedId)).toEqual(['4', '5', '6']);
    expect(arrows[1].coverage).toBe(0); // first inner arrow never called
    expect(arrows[2].coverage).toBe(1); // second inner arrow called
  });
});

describe('regression: body reported below the declaration is still measured', () => {
  // `const Header = (...) => (` puts the body four lines below the declaration
  const COMPONENT_SOURCE = `const Header = ({
  className,
  ...props
}: Props) => (
  <div
    className={cn("flex", className)}
    {...props}
  />
);
`;

  it('measures a component whose body starts below the declaration line', () => {
    const entry = {
      fnMap: {
        // decl on the declaration line, body four lines below it
        '0': record('(anonymous_0)', 1, 6, 5, 2, 9, 2),
      },
      statementMap: { '0': stmt(5, 2, 8, 5) },
      s: { 0: 1 },
      f: { 0: 1 },
    };
    const rows = analyzeSource(COMPONENT_SOURCE, entry, 'sample.tsx');
    expect(rows).toHaveLength(1);
    expect(rows[0].matched).toBe(true);
    expect(rows[0].coverage).toBe(1);
    expect(rows[0].crap).toBe(1);
  });

  it('measures a constructor and getters named after their class keys', () => {
    const source = `export class ApiError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ApiError';
  }

  get response(): unknown {
    return undefined;
  }
}
`;
    const entry = {
      fnMap: {
        '0': record('constructor', 2, 2, 2, 31, 5, 3),
        '1': record('response', 7, 2, 7, 26, 9, 3),
      },
      statementMap: {
        '0': stmt(3, 4, 3, 20),
        '1': stmt(4, 4, 4, 24),
        '2': stmt(8, 4, 8, 22),
      },
      s: { 0: 1, 1: 1, 2: 0 },
      f: { 0: 1, 1: 0 },
    };
    const rows = analyzeSource(source, entry, 'sample.ts');
    const ctor = rows.find((r) => r.name === 'constructor');
    const getter = rows.find((r) => r.name === 'response');

    expect(ctor).toMatchObject({ matchedId: '0', coverage: 1 });
    expect(getter).toMatchObject({ matchedId: '1', coverage: 0 });
    expect(rows.every((r) => r.coverage !== null)).toBe(true);
  });

  it('binds identical names used in two different scopes separately', () => {
    const source = `export function outer() {
  function helper(n: number) {
    if (n) return 1;
    return 2;
  }
  return helper(1);
}

export function other() {
  function helper(n: number) {
    return n;
  }
  return helper(2);
}
`;
    const entry = {
      fnMap: {
        '0': record('outer', 1, 16, 1, 24, 7, 1),
        '1': record('helper', 2, 11, 2, 29, 5, 3),
        '2': record('other', 9, 16, 9, 24, 14, 1),
        '3': record('helper_2', 10, 11, 10, 29, 12, 3),
      },
      statementMap: {
        '0': stmt(3, 4, 3, 20), // if (n)
        '1': stmt(3, 9, 3, 17), // return 1
        '2': stmt(4, 4, 4, 13), // return 2 (never reached)
        '3': stmt(6, 2, 6, 17), // return helper(1)
        '4': stmt(11, 4, 11, 13), // return n
        '5': stmt(13, 2, 13, 17), // return helper(2)
      },
      s: { 0: 1, 1: 1, 2: 0, 3: 1, 4: 1, 5: 1 },
      f: { 0: 1, 1: 1, 2: 1, 3: 1 },
    };
    const rows = analyzeSource(source, entry, 'sample.ts');
    const first = rows.find((r) => r.name === 'helper' && r.line === 2);
    const second = rows.find((r) => r.name === 'helper' && r.line === 10);

    // Each helper owns three and one of its own instructions respectively
    expect(first).toMatchObject({ matchedId: '1' });
    expect(first.coverage).toBeCloseTo(2 / 3, 10);
    expect(second).toMatchObject({ matchedId: '3', coverage: 1 });
  });

  it('does not borrow a same-named record from another range', () => {
    // The only record sits far away from the function, so nothing matches
    const source = `export function leaf() {\n  if (x) return 1;\n  return 0;\n}\n`;
    const entry = {
      fnMap: { '0': record('elsewhere', 40, 2, 40, 20, 42, null) },
      statementMap: { '0': stmt(41, 4, 41, 12) },
      s: { 0: 1 },
      f: { 0: 1 },
    };
    const rows = analyzeSource(source, entry, 'sample.ts');
    expect(rows[0].matched).toBe(false);
    expect(rows[0].coverage).toBeNull();
    expect(rows[0].matchedId).toBeNull();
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

describe('argument parsing', () => {
  it('defaults the threshold to 10 when the flag is absent', () => {
    expect(parseThreshold([])).toEqual({ threshold: 10 });
  });

  it.each([
    ['--threshold=0', 0],
    ['--threshold=10', 10],
    ['--threshold=2.5', 2.5],
  ])('accepts %s', (flag, expected) => {
    expect(parseThreshold([flag])).toEqual({ threshold: expected });
  });

  it.each([
    ['--threshold=abc', 'not a number'],
    ['--threshold=', 'empty value'],
    ['--threshold=-1', 'negative'],
    ['--threshold=Infinity', 'infinite'],
  ])('rejects %s (%s)', (flag) => {
    const result = parseThreshold([flag]);
    expect(result.threshold).toBeUndefined();
    expect(result.error).toContain('--threshold');
  });

  it('defaults the scope to src when the flag is absent', () => {
    expect(parseScope([])).toEqual({ label: 'src', paths: ['src'] });
  });

  it('expands the categories preset', () => {
    const result = parseScope(['--scope=categories']);
    expect(result.label).toBe('categories');
    expect(result.paths).toEqual(['src/features/categories', 'src/utils/category-utils.ts']);
  });

  it('treats any other scope value as a path', () => {
    expect(parseScope(['--scope=src/lib'])).toEqual({ label: 'src/lib', paths: ['src/lib'] });
  });

  it('rejects an empty scope value', () => {
    const result = parseScope(['--scope=']);
    expect(result.paths).toBeUndefined();
    expect(result.error).toContain('--scope');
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
    // The categories preset also references src/utils/category-utils.ts
    const utilsDir = join(tmpRoot, 'src', 'utils');
    mkdirSync(utilsDir, { recursive: true });
    writeFileSync(join(utilsDir, 'category-utils.ts'), 'export const util = (x: number) => x;\n');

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

  it('fails the strict gate on a file whose never-called function measures 0%', () => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    tmpRoot = mkdtempSync(join(tmpdir(), 'crap-test-'));
    mkdirSync(join(tmpRoot, 'src'));
    const filePath = join(tmpRoot, 'src', 'duplicates.ts');
    writeFileSync(filePath, DUPLICATE_SOURCE);

    const coverageDir = join(tmpRoot, 'coverage');
    mkdirSync(coverageDir);
    writeFileSync(
      join(coverageDir, 'coverage-final.json'),
      JSON.stringify({ [filePath]: duplicateEntry() }),
    );

    // same_2 has C=3 and 0% coverage -> CRAP 12, above the threshold of 10
    expect(run(['--strict', '--scope=src/duplicates.ts', '--threshold=10'], tmpRoot)).toBe(1);
    // Equality with the threshold is allowed
    expect(run(['--strict', '--scope=src/duplicates.ts', '--threshold=12'], tmpRoot)).toBe(0);
    expect(run(['--scope=src/duplicates.ts', '--threshold=10'], tmpRoot)).toBe(0);
  });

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

  it('rejects invalid --threshold values with a clear error and exit code 2', () => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const root = scaffold();
    for (const bad of ['--threshold=abc', '--threshold=', '--threshold=-1', '--threshold=Infinity']) {
      expect(run([bad], root), bad).toBe(2);
    }
    const errors = vi.mocked(console.error).mock.calls.map((c) => String(c[0])).join('\n');
    expect(errors).toContain('--threshold');
  });

  it('accepts a zero or fractional threshold and compares with equality', () => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    const root = scaffold();
    // leaf: C=2, coverage 50% -> CRAP = 4 * 0.125 + 2 = 2.5
    expect(run(['--strict', '--threshold=0'], root)).toBe(1);
    expect(run(['--threshold=0'], root)).toBe(0);
    expect(run(['--strict', '--threshold=2.5'], root)).toBe(0);
    expect(run(['--strict', '--threshold=2.4'], root)).toBe(1);
  });

  it('reports parse errors with the file path and the reason', () => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const root = scaffold();
    writeFileSync(join(root, 'src', 'features', 'categories', 'broken.ts'), 'export const x = (; ');
    expect(run([], root)).toBe(0);
    const logged = [
      ...vi.mocked(console.log).mock.calls,
      ...vi.mocked(console.error).mock.calls,
    ]
      .map((c) => String(c[0]))
      .join('\n');
    expect(logged).toContain('broken.ts');
  });

  it('fails strict mode when a file cannot be parsed', () => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const root = scaffold();
    writeFileSync(join(root, 'src', 'features', 'categories', 'broken.ts'), 'export const x = (; ');
    expect(run(['--strict'], root)).toBe(1);
  });

  it('analyzes all production sources by default, beyond the categories scope', () => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    const root = scaffold();
    mkdirSync(join(root, 'src', 'lib'));
    writeFileSync(join(root, 'src', 'lib', 'thing.ts'), 'export const thing = (x: number) => x * 2;\n');
    run([], root);
    const logged = vi.mocked(console.log).mock.calls.map((c) => String(c[0])).join('\n');
    expect(logged).toContain('thing.ts');
    expect(logged).toContain('leaf.ts');
  });

  it('restricts analysis to the categories preset with --scope=categories', () => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    const root = scaffold();
    mkdirSync(join(root, 'src', 'lib'));
    writeFileSync(join(root, 'src', 'lib', 'thing.ts'), 'export const thing = (x: number) => x * 2;\n');
    run(['--scope=categories'], root);
    const logged = vi.mocked(console.log).mock.calls.map((c) => String(c[0])).join('\n');
    expect(logged).toContain('leaf.ts');
    expect(logged).not.toContain('thing.ts');
  });

  it('exits 2 for an unknown or empty --scope', () => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const root = scaffold();
    expect(run(['--scope=bogus'], root)).toBe(2);
    expect(run(['--scope=no-such-dir'], root)).toBe(2);
    expect(run(['--scope='], root)).toBe(2);
    const errors = vi.mocked(console.error).mock.calls.map((c) => String(c[0])).join('\n');
    expect(errors).toContain('--scope');
  });

  it('fails strict mode when the analyzed file set is empty', () => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    tmpRoot = mkdtempSync(join(tmpdir(), 'crap-test-'));
    // Only a test file under src: nothing production is analyzed
    mkdirSync(join(tmpRoot, 'src'));
    writeFileSync(join(tmpRoot, 'src', 'a.test.ts'), 'export const a = 1;\n');
    mkdirSync(join(tmpRoot, 'coverage'));
    writeFileSync(join(tmpRoot, 'coverage', 'coverage-final.json'), '{}');
    expect(run(['--strict'], tmpRoot)).toBe(1);
  });
});
