import Anthropic from '@anthropic-ai/sdk';
import type { Finding, Operation, TestCase } from './types.js';
import { sample } from './samples.js';

export interface TextModel {
  ask(system: string, prompt: string, maxTokens?: number): Promise<string>;
}

export class Claude implements TextModel {
  private client: Anthropic;
  constructor(readonly model = process.env.API_AGENT_MODEL || 'claude-sonnet-5-5', client?: Anthropic) {
    this.client = client ?? new Anthropic();
  }
  async ask(system: string, prompt: string, maxTokens = 2000): Promise<string> {
    const res = await this.client.messages.create({ model: this.model, max_tokens: maxTokens, system, messages: [{ role: 'user', content: prompt }] });
    return res.content.map((b) => (b.type === 'text' ? b.text : '')).join('');
  }
}

export const CASES_PROMPT = `You are a senior API tester. The rule engine already covers: valid requests, missing required fields,
wrong types, min/max boundaries, enums, formats, patterns, unknown fields, missing auth and unknown ids.
Your job is what rules can't see: BUSINESS RULES described in summaries and descriptions
(discounts, limits, state transitions, calculations, cross-field rules).
Return ONLY a JSON array (max 6 items, [] if nothing applies) of:
{"title": "...", "body": {...} | null, "expect": {"kind": "success"|"client-error"|"not-found", "bodyEquals": {"dot.path": value}}, "rationale": "which sentence of the spec this tests"}
Only use bodyEquals for values you can derive from the spec itself. Never invent business rules the spec does not state.`;

/** Ask Claude for business-rule cases. Anything malformed is dropped rather than trusted. */
export async function suggestCases(op: Operation, model: TextModel): Promise<TestCase[]> {
  const view = {
    method: op.method, path: op.path, summary: op.summary, description: op.description,
    requestSchema: op.requestSchema, exampleRequest: op.requestExample ?? (op.requestSchema ? sample(op.requestSchema) : undefined),
    responses: Object.keys(op.responses),
  };
  const text = await model.ask(CASES_PROMPT, JSON.stringify(view, null, 2));
  return parseSuggestedCases(text, op);
}

export function parseSuggestedCases(text: string, op: Operation): TestCase[] {
  const m = text.match(/\[[\s\S]*\]/);
  if (!m) return [];
  let raw: unknown;
  try {
    raw = JSON.parse(m[0]);
  } catch {
    return [];
  }
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((c) => c && typeof c.title === 'string' && ['success', 'client-error', 'not-found'].includes(c.expect?.kind))
    .slice(0, 6)
    .map((c, i) => ({
      id: `${op.operationId}.ai.${i + 1}`,
      operationId: op.operationId,
      method: op.method,
      path: op.path,
      title: String(c.title).slice(0, 160),
      technique: 'business-rule' as const,
      body: op.requestSchema ? (c.body ?? undefined) : undefined,
      auth: true,
      expect: { kind: c.expect.kind, bodyEquals: c.expect.bodyEquals && typeof c.expect.bodyEquals === 'object' ? c.expect.bodyEquals : undefined },
      source: 'ai' as const,
      rationale: typeof c.rationale === 'string' ? c.rationale.slice(0, 300) : undefined,
    }));
}

export const REPORT_PROMPT = `You write bug reports for developers. For each finding, write a concise Jira-style report in Markdown:
### <ID>: <title>
**Severity:** ... **Endpoint:** ...
**Impact:** one or two sentences on what this means for users or the business (be concrete, don't exaggerate)
**Steps to reproduce:** the curl command as given
**Expected / Actual**
**Likely cause:** one sentence, phrased as a hypothesis
Use only the facts provided.`;

export async function writeBugReports(findings: Finding[], model: TextModel): Promise<string> {
  const facts = findings.map((f) => ({ id: f.id, severity: f.severity, title: f.title, endpoint: f.operationId, technique: f.technique, field: f.field, expected: f.expected, actual: f.actual, curl: f.curl }));
  return model.ask(REPORT_PROMPT, JSON.stringify(facts, null, 2), 4000);
}
