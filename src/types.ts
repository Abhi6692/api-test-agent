export type JsonSchema = Record<string, any>;

export interface Operation {
  operationId: string;
  method: string; // upper case
  path: string;
  summary?: string;
  description?: string;
  pathParams: { name: string; schema: JsonSchema; example?: unknown; createWith?: string }[];
  queryParams: { name: string; required: boolean; schema: JsonSchema }[];
  requestSchema?: JsonSchema;
  requestExample?: unknown;
  requestRequired: boolean;
  responses: Record<string, JsonSchema | undefined>; // status -> schema (undefined = no body)
  secured: boolean;
}

export type Technique =
  | 'happy'
  | 'happy-all-fields'
  | 'boundary-valid'
  | 'missing-required'
  | 'wrong-type'
  | 'boundary-invalid'
  | 'invalid-enum'
  | 'invalid-format'
  | 'invalid-pattern'
  | 'unknown-field'
  | 'no-auth'
  | 'not-found'
  | 'business-rule';

export interface TestCase {
  id: string;
  operationId: string;
  method: string;
  path: string;
  title: string;
  technique: Technique;
  field?: string;
  body?: unknown;
  query?: Record<string, string>;
  /** fixed path params; any not given are resolved at run time (example or a freshly created resource) */
  pathParams?: Record<string, string>;
  auth: boolean;
  expect: { kind: 'success' | 'client-error' | 'unauthorized' | 'not-found'; bodyEquals?: Record<string, unknown> };
  source: 'rules' | 'ai';
  rationale?: string;
}

export type Severity = 'critical' | 'high' | 'medium' | 'low';

export interface CaseResult {
  case: TestCase;
  status: number;
  url: string;
  requestBody?: unknown;
  responseBody: unknown;
  durationMs: number;
  pass: boolean;
  problems: string[];
}

export interface Finding {
  id: string;
  severity: Severity;
  title: string;
  operationId: string;
  technique: Technique;
  field?: string;
  expected: string;
  actual: string;
  curl: string;
  evidence: CaseResult[];
}
