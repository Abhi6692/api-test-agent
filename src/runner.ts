import AjvModule from 'ajv';
import formatsModule from 'ajv-formats';
import type { CaseResult, Finding, Operation, Severity, TestCase } from './types.js';
import { successCodes } from './spec.js';
import { sample } from './samples.js';

export interface RunOptions {
  baseUrl: string;
  /** Full Authorization header value, e.g. "Bearer abc" */
  auth?: string;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}

// OpenAPI 3.0 schemas are close to JSON Schema draft-07; strict mode off so `example`, `x-*` etc. are tolerated.
// ajv ships CommonJS; under NodeNext the constructor sits on .default
const Ajv = (AjvModule as unknown as { default: typeof AjvModule.default }).default ?? AjvModule;
const addFormats = (formatsModule as unknown as { default: typeof formatsModule.default }).default ?? formatsModule;
const ajv = new Ajv({ strict: false, allErrors: true });
addFormats(ajv);

export function validateBody(schema: object | undefined, body: unknown): string[] {
  if (!schema) return [];
  const validate = ajv.compile(schema);
  if (validate(body)) return [];
  return (validate.errors ?? []).slice(0, 5).map((e: { instancePath: string; message?: string; params?: Record<string, unknown> }) => `${e.instancePath || '(root)'} ${e.message}${e.params && 'missingProperty' in e.params ? ` (${String(e.params.missingProperty)})` : ''}`);
}

export class Runner {
  private f: typeof fetch;
  constructor(private ops: Operation[], private opts: RunOptions) {
    this.f = opts.fetchImpl ?? fetch;
  }

  private headers(c: TestCase): Record<string, string> {
    const h: Record<string, string> = { accept: 'application/json' };
    if (c.body !== undefined) h['content-type'] = 'application/json';
    if (c.auth && this.opts.auth) h.authorization = this.opts.auth;
    return h;
  }

  private async send(method: string, url: string, headers: Record<string, string>, body?: unknown) {
    const started = performance.now();
    const res = await this.f(url, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(this.opts.timeoutMs ?? 10_000),
    });
    const text = await res.text();
    let parsed: unknown = text;
    try {
      parsed = text ? JSON.parse(text) : undefined;
    } catch {
      /* keep text */
    }
    return { status: res.status, body: parsed, ms: Math.round(performance.now() - started) };
  }

  /** Fill path params: explicit value > example > create a fresh resource through the operation that owns it. */
  private async resolvePath(op: Operation, fixed: Record<string, string> = {}): Promise<string> {
    let path = op.path;
    for (const p of op.pathParams) {
      let value = fixed[p.name] ?? (p.example !== undefined ? String(p.example) : undefined);
      if (value === undefined) value = await this.createResource(op, p.createWith);
      path = path.replace(`{${p.name}}`, encodeURIComponent(value));
    }
    return path;
  }

  private async createResource(op: Operation, createWith?: string): Promise<string> {
    const parent = op.path.replace(/\/\{[^}]+\}$/, '');
    const creator = this.ops.find((o) => (createWith ? o.operationId === createWith : o.method === 'POST' && o.path === parent));
    if (!creator) throw new Error(`Can't find a value for ${op.path}: add an example or x-create-with to the path parameter`);
    const body = creator.requestExample ?? sample(creator.requestSchema);
    const r = await this.send('POST', this.opts.baseUrl + creator.path, { 'content-type': 'application/json', ...(this.opts.auth ? { authorization: this.opts.auth } : {}) }, body);
    const id = (r.body as Record<string, unknown>)?.id;
    if (r.status >= 300 || id === undefined) throw new Error(`Setup failed: ${creator.operationId} returned ${r.status}`);
    return String(id);
  }

  async run(c: TestCase): Promise<CaseResult> {
    const op = this.ops.find((o) => o.operationId === c.operationId)!;
    let path: string;
    try {
      path = await this.resolvePath(op, c.pathParams);
    } catch (err) {
      return { case: c, status: 0, url: op.path, responseBody: undefined, durationMs: 0, pass: false, problems: [(err as Error).message] };
    }
    const url = this.opts.baseUrl + path + (c.query ? `?${new URLSearchParams(c.query)}` : '');
    const r = await this.send(c.method, url, this.headers(c), c.body).catch((err: Error) => ({ status: 0, body: err.message, ms: 0 }));
    const problems = judge(op, c, r.status, r.body);
    return { case: c, status: r.status, url, requestBody: c.body, responseBody: r.body, durationMs: r.ms, pass: problems.length === 0, problems };
  }

  async runAll(cases: TestCase[], onResult?: (r: CaseResult) => void): Promise<CaseResult[]> {
    const out: CaseResult[] = [];
    for (const c of cases) {
      const r = await this.run(c);
      onResult?.(r);
      out.push(r);
    }
    return out;
  }
}

/** Decide whether a response is acceptable for this case, and say why not. */
export function judge(op: Operation, c: TestCase, status: number, body: unknown): string[] {
  const problems: string[] = [];
  if (status === 0) return [`No response: ${String(body)}`];
  if (status >= 500) problems.push(`Server error ${status}`);
  else
    switch (c.expect.kind) {
      case 'success':
        if (status >= 300) problems.push(`Expected success (${successCodes(op).join('/') || '2xx'}), got ${status}`);
        break;
      case 'client-error':
        if (status < 400) problems.push(`Invalid input was accepted (${status})`);
        break;
      case 'unauthorized':
        if (status !== 401 && status !== 403) problems.push(`Expected 401/403 without credentials, got ${status}`);
        break;
      case 'not-found':
        if (status !== 404) problems.push(`Expected 404, got ${status}`);
        break;
    }

  // Contract: whatever the status, if the spec documents a body for it, the body must match.
  const schema = op.responses[String(status)];
  if (schema && status < 500) {
    const errs = validateBody(schema, body);
    if (errs.length) problems.push(`Response ${status} violates the documented schema: ${errs.join('; ')}`);
  } else if (status < 500 && !(String(status) in op.responses) && !(`${String(status)[0]}XX` in op.responses) && !('default' in op.responses)) {
    problems.push(`Status ${status} is not documented for ${op.operationId}`);
  }

  for (const [path, want] of Object.entries(c.expect.bodyEquals ?? {})) {
    const got = path.split('.').reduce<any>((o, k) => o?.[k], body);
    if (JSON.stringify(got) !== JSON.stringify(want)) problems.push(`Expected ${path} = ${JSON.stringify(want)}, got ${JSON.stringify(got)}`);
  }
  return problems;
}

export function severityOf(r: CaseResult): Severity {
  const p = r.problems.join(' ');
  if (r.case.technique === 'no-auth' && r.status >= 200 && r.status < 300) return 'critical';
  if (/Server error/.test(p)) return 'high';
  if (/Invalid input was accepted|Expected success|Expected .* = /.test(p)) return 'medium';
  if (/violates the documented schema/.test(p)) return 'medium';
  return 'low';
}

function curl(r: CaseResult): string {
  const parts = [`curl -i -X ${r.case.method} '${r.url}'`];
  if (r.case.auth) parts.push(`-H 'Authorization: <token>'`);
  if (r.requestBody !== undefined) parts.push(`-H 'Content-Type: application/json' -d '${JSON.stringify(r.requestBody).replace(/'/g, "'\\''")}'`);
  return parts.join(' \\\n  ');
}

const RANK: Record<Severity, number> = { critical: 0, high: 1, medium: 2, low: 3 };

/** One finding per root cause: the same problem on the same operation and field is one bug, not five. */
export function toFindings(results: CaseResult[]): Finding[] {
  const groups = new Map<string, CaseResult[]>();
  for (const r of results.filter((x) => !x.pass)) {
    const kind = r.problems[0].replace(/\d{3}/g, 'NNN').replace(/:.*$/, '');
    const key = `${r.case.operationId}|${r.case.field ?? ''}|${kind}`;
    groups.set(key, [...(groups.get(key) ?? []), r]);
  }
  const findings = [...groups.values()].map((rs, i) => {
    const r = rs[0];
    const sev = rs.map(severityOf).sort((a, b) => RANK[a] - RANK[b])[0];
    return {
      id: `F${i + 1}`,
      severity: sev,
      title: titleFor(r),
      operationId: r.case.operationId,
      technique: r.case.technique,
      field: r.case.field,
      expected: expectedText(r.case),
      actual: `${r.status} ${typeof r.responseBody === 'object' ? JSON.stringify(r.responseBody).slice(0, 300) : String(r.responseBody ?? '').slice(0, 300)}${r.problems.length ? `\n${r.problems.join('\n')}` : ''}`,
      curl: curl(r),
      evidence: rs,
    } satisfies Finding;
  });
  return findings.sort((a, b) => RANK[a.severity] - RANK[b.severity]).map((f, i) => ({ ...f, id: `F${i + 1}` }));
}

function titleFor(r: CaseResult): string {
  const op = `${r.case.method} ${r.case.path}`;
  const p = r.problems[0];
  if (r.case.technique === 'no-auth' && r.status < 300) return `${op} works without authentication`;
  if (/Server error/.test(p)) return `${op} crashes (${r.status}) when ${r.case.title.replace(/ is rejected$| is accepted$| succeeds$/, '').replace(/^"/, '').replace(/"/, '')}`;
  if (/Invalid input was accepted/.test(p)) return `${op} accepts invalid input: ${r.case.title.replace(/ is rejected$/, '')}`;
  if (/violates the documented schema/.test(p)) return `${op} response does not match the contract: ${p.split(': ').slice(1).join(': ')}`;
  return `${op}: ${p}`;
}

function expectedText(c: TestCase): string {
  switch (c.expect.kind) {
    case 'success': return 'A 2xx response matching the documented schema';
    case 'client-error': return 'A 4xx response explaining the validation error';
    case 'unauthorized': return '401 or 403';
    case 'not-found': return '404';
  }
}

/** Exit-code policy: fail when any finding is at or above the threshold; "none" never fails. */
export function shouldFail(severities: Severity[], failOn: string): boolean {
  if (failOn === 'none') return false;
  if (!(failOn in RANK)) throw new Error(`--fail-on must be one of critical, high, medium, low, none (got "${failOn}")`);
  return severities.some((s) => RANK[s] <= RANK[failOn as Severity]);
}
