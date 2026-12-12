import { readFileSync } from 'node:fs';
import { parse } from 'yaml';
import type { JsonSchema, Operation } from './types.js';

const METHODS = ['get', 'post', 'put', 'patch', 'delete'];

/** Inline every internal $ref ("#/components/..."). Cycles are cut off after a few levels. */
export function deref(node: unknown, root: any, depth = 0): any {
  if (Array.isArray(node)) return node.map((n) => deref(n, root, depth));
  if (!node || typeof node !== 'object') return node;
  const obj = node as Record<string, unknown>;
  if (typeof obj.$ref === 'string') {
    if (depth > 8) return {};
    const target = obj.$ref.replace(/^#\//, '').split('/').reduce((o: any, k) => o?.[k.replace(/~1/g, '/').replace(/~0/g, '~')], root);
    if (target === undefined) throw new Error(`Unresolved $ref ${obj.$ref}`);
    return deref(target, root, depth + 1);
  }
  return Object.fromEntries(Object.entries(obj).map(([k, v]) => [k, deref(v, root, depth)]));
}

export interface ApiSpec {
  title: string;
  operations: Operation[];
}

export function loadSpec(path: string): ApiSpec {
  return parseSpec(parse(readFileSync(path, 'utf8')));
}

export function parseSpec(doc: any): ApiSpec {
  if (!doc?.openapi?.startsWith?.('3')) throw new Error('Only OpenAPI 3.x specs are supported');
  const globalSecurity = Array.isArray(doc.security) && doc.security.length > 0;
  const operations: Operation[] = [];

  for (const [path, rawItem] of Object.entries<any>(doc.paths ?? {})) {
    const item = deref(rawItem, doc);
    for (const method of METHODS) {
      const op = item[method];
      if (!op) continue;
      const params = [...(item.parameters ?? []), ...(op.parameters ?? [])];
      const json = op.requestBody?.content?.['application/json'];
      const responses: Operation['responses'] = {};
      for (const [code, r] of Object.entries<any>(op.responses ?? {})) responses[code] = r?.content?.['application/json']?.schema;
      operations.push({
        operationId: op.operationId ?? `${method}_${path}`.replace(/[^a-zA-Z0-9]+/g, '_'),
        method: method.toUpperCase(),
        path,
        summary: op.summary,
        description: op.description,
        pathParams: params.filter((p) => p.in === 'path').map((p) => ({ name: p.name, schema: p.schema ?? {}, example: p.example ?? p.schema?.example, createWith: p['x-create-with'] })),
        queryParams: params.filter((p) => p.in === 'query').map((p) => ({ name: p.name, required: !!p.required, schema: p.schema ?? {} })),
        requestSchema: json?.schema as JsonSchema | undefined,
        requestExample: json?.example,
        requestRequired: !!op.requestBody?.required,
        responses,
        secured: op.security !== undefined ? op.security.length > 0 : globalSecurity,
      });
    }
  }
  return { title: doc.info?.title ?? 'API', operations };
}

export const successCodes = (op: Operation) => Object.keys(op.responses).filter((c) => /^2/.test(c)).map(Number);
export const documents = (op: Operation, code: number) => String(code) in op.responses;
