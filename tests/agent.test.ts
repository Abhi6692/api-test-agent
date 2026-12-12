import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApi, STAFF_TOKEN } from '../demo-api/server.js';
import { loadSpec, parseSpec } from '../src/spec.js';
import { generateAll, generateCases } from '../src/generate.js';
import { judge, Runner, shouldFail, toFindings, validateBody } from '../src/runner.js';
import { sample, stringOfLength } from '../src/samples.js';
import { parseSuggestedCases, suggestCases, writeBugReports } from '../src/ai.js';
import { toJUnit, toMarkdown } from '../src/report.js';
import type { TextModel } from '../src/ai.js';

const spec = loadSpec('demo-api/openapi.yaml');
const createOrder = spec.operations.find((o) => o.operationId === 'createOrder')!;

describe('spec loading', () => {
  it('resolves $refs and reads every operation', () => {
    expect(spec.operations.map((o) => o.operationId).sort()).toEqual(['cancelOrder', 'createOrder', 'getOrder', 'listProducts']);
    expect(createOrder.requestSchema?.properties.quantity.maximum).toBe(10);
    expect(spec.operations.find((o) => o.operationId === 'cancelOrder')!.secured).toBe(true);
  });
  it('rejects Swagger 2', () => {
    expect(() => parseSpec({ swagger: '2.0' })).toThrow(/OpenAPI 3/);
  });
});

describe('test data', () => {
  it('builds valid samples that respect constraints', () => {
    const body = sample(createOrder.requestSchema!) as Record<string, unknown>;
    expect(validateBody(createOrder.requestSchema!, body)).toEqual([]);
    expect(validateBody(createOrder.requestSchema!, sample(createOrder.requestSchema!, { allFields: true }))).toEqual([]);
  });
  it('makes exact-length strings that keep their format', () => {
    const email = stringOfLength({ format: 'email' }, 80);
    expect(email).toHaveLength(80);
    expect(email).toMatch(/@example\.com$/);
    expect(stringOfLength({ pattern: '^[A-Z0-9]+$' }, 12)).toBe('AAAAAAAAAAAA');
  });
});

describe('case generation', () => {
  const cases = generateCases(createOrder);
  const titles = cases.map((c) => c.title);
  it('applies boundary value analysis on both sides of every limit', () => {
    expect(titles).toEqual(expect.arrayContaining([
      '"quantity" at minimum 1 is accepted', '"quantity" below minimum (0) is rejected',
      '"quantity" at maximum 10 is accepted', '"quantity" above maximum (11) is rejected',
      '"couponCode" one above maximum length (13) is rejected',
    ]));
  });
  it('covers required fields, types, enums, formats and unknown fields', () => {
    const techniques = new Set(cases.map((c) => c.technique));
    for (const t of ['happy', 'happy-all-fields', 'missing-required', 'wrong-type', 'invalid-enum', 'invalid-format', 'invalid-pattern', 'unknown-field']) expect(techniques).toContain(t);
  });
  it('every "should be accepted" body is actually valid per the spec', () => {
    for (const c of cases.filter((x) => x.expect.kind === 'success')) expect(validateBody(createOrder.requestSchema!, c.body), c.title).toEqual([]);
  });
  it('every "should be rejected" body is actually invalid per the spec', () => {
    for (const c of cases.filter((x) => x.expect.kind === 'client-error')) expect(validateBody(createOrder.requestSchema!, c.body).length, c.title).toBeGreaterThan(0);
  });
  it('adds auth and not-found cases where the spec documents them', () => {
    const del = generateCases(spec.operations.find((o) => o.operationId === 'cancelOrder')!);
    expect(del.map((c) => c.technique)).toEqual(['happy', 'no-auth', 'not-found']);
  });
  it('runs destructive operations last', () => {
    expect(generateAll(spec.operations).at(-1)!.method).toBe('DELETE');
  });
});

describe('judging responses', () => {
  const c = generateCases(createOrder).find((x) => x.technique === 'missing-required')!;
  it('flags 5xx regardless of expectation', () => {
    expect(judge(createOrder, c, 500, {})).toContain('Server error 500');
  });
  it('flags accepted invalid input and contract violations', () => {
    expect(judge(createOrder, c, 201, { id: 'x' }).join()).toMatch(/Invalid input was accepted.*violates the documented schema/);
  });
  it('flags undocumented status codes', () => {
    expect(judge(createOrder, c, 422, { error: 'x' })).toContain('Status 422 is not documented for createOrder');
  });
});

describe('exit-code policy', () => {
  it('fails at or above the threshold, never with "none"', () => {
    expect(shouldFail(['medium'], 'high')).toBe(false);
    expect(shouldFail(['medium', 'critical'], 'high')).toBe(true);
    expect(shouldFail(['low'], 'low')).toBe(true);
    expect(shouldFail(['critical'], 'none')).toBe(false);
    expect(() => shouldFail([], 'severe')).toThrow(/--fail-on/);
  });
});

describe('against the demo API', () => {
  let buggy: Server, fixed: Server;
  const url = (s: Server) => `http://localhost:${(s.address() as AddressInfo).port}`;
  beforeAll(async () => {
    buggy = createApi().listen(0);
    fixed = createApi({ fixed: true }).listen(0);
    await new Promise((r) => setTimeout(r, 50));
  });
  afterAll(() => {
    buggy.close();
    fixed.close();
  });

  const run = (s: Server) => new Runner(spec.operations, { baseUrl: url(s), auth: `Bearer ${STAFF_TOKEN}` }).runAll(generateAll(spec.operations));

  it('finds all four planted bugs, ranked by severity', async () => {
    const findings = toFindings(await run(buggy));
    expect(findings.map((f) => [f.severity, f.technique, f.field ?? ''])).toEqual([
      ['critical', 'no-auth', ''],
      ['high', 'boundary-invalid', 'couponCode'],
      ['medium', 'happy', ''],
      ['medium', 'boundary-invalid', 'quantity'],
    ]);
    expect(findings[2].title).toMatch(/createdAt/);
  });

  it('reports nothing on the fixed API (no false positives)', async () => {
    const results = await run(fixed);
    expect(results.filter((r) => !r.pass).map((r) => `${r.case.id}: ${r.problems}`)).toEqual([]);
  });

  it('writes Markdown and JUnit reports with reproducible curl commands', async () => {
    const results = await run(buggy);
    const md = toMarkdown(spec.title, url(buggy), results, toFindings(results));
    expect(md).toContain('🟥 1 critical');
    expect(md).toContain("curl -i -X POST");
    expect(toJUnit(spec.title, results)).toContain(`failures="4"`);
  });
});

describe('Claude layer', () => {
  const fake = (reply: string): TextModel & { prompts: string[] } => {
    const prompts: string[] = [];
    return { prompts, ask: async (_s, p) => (prompts.push(p), reply) };
  };
  it('turns suggested business-rule cases into runnable cases', async () => {
    const model = fake('Here you go:\n[{"title":"SAVE10 gives 10% off","body":{"productId":"backpack","quantity":1,"email":"a@b.co","couponCode":"SAVE10"},"expect":{"kind":"success","bodyEquals":{"total":224910}},"rationale":"SAVE10 gives 10% off"}]');
    const cases = await suggestCases(createOrder, model);
    expect(cases[0]).toMatchObject({ technique: 'business-rule', source: 'ai', expect: { kind: 'success', bodyEquals: { total: 224910 } } });
    expect(model.prompts[0]).toContain('SAVE10 gives 10% off');
  });
  it('drops malformed suggestions instead of trusting them', () => {
    expect(parseSuggestedCases('not json', createOrder)).toEqual([]);
    expect(parseSuggestedCases('[{"title":"x","expect":{"kind":"maybe"}}]', createOrder)).toEqual([]);
  });
  it('checks expected values from AI cases against the real response', async () => {
    const s = createApi({ fixed: true }).listen(0);
    await new Promise((r) => setTimeout(r, 30));
    const [c] = parseSuggestedCases('[{"title":"SAVE10","body":{"productId":"backpack","quantity":1,"email":"a@b.co","couponCode":"SAVE10"},"expect":{"kind":"success","bodyEquals":{"total":224910}}}]', createOrder);
    const r = await new Runner(spec.operations, { baseUrl: url(s) }).run(c);
    s.close();
    expect(r.pass).toBe(true);
  });
  it('passes findings to the bug-report writer as facts only', async () => {
    const model = fake('### F1 ...');
    const s = createApi().listen(0);
    await new Promise((r) => setTimeout(r, 30));
    const findings = toFindings(await new Runner(spec.operations, { baseUrl: url(s), auth: `Bearer ${STAFF_TOKEN}` }).runAll(generateAll(spec.operations)));
    s.close();
    expect(await writeBugReports(findings, model)).toBe('### F1 ...');
    expect(JSON.parse(model.prompts[0])).toHaveLength(4);
  });
});

function url(s: Server) {
  return `http://localhost:${(s.address() as AddressInfo).port}`;
}
