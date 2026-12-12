import type { JsonSchema, Operation, TestCase, Technique } from './types.js';
import { sample, stringOfLength, wrongType } from './samples.js';
import { documents } from './spec.js';

/**
 * Classic test design techniques, applied mechanically to every operation in the spec:
 * equivalence partitions (valid / wrong type / bad enum / bad format), boundary values,
 * required-field removal, unknown fields, authentication and not-found.
 */
export function generateCases(op: Operation): TestCase[] {
  const cases: TestCase[] = [];
  const base = op.requestExample !== undefined && op.requestSchema ? structuredClone(op.requestExample) : op.requestSchema ? sample(op.requestSchema) : undefined;
  const add = (technique: Technique, title: string, extra: Partial<TestCase> = {}) =>
    cases.push({
      id: `${op.operationId}.${technique}${extra.field ? `.${extra.field}` : ''}${cases.filter((c) => c.technique === technique && c.field === extra.field).length ? `.${cases.length}` : ''}`,
      operationId: op.operationId,
      method: op.method,
      path: op.path,
      title,
      technique,
      auth: true,
      body: base,
      expect: { kind: 'client-error' },
      source: 'rules',
      ...extra,
    });

  add('happy', `${op.method} ${op.path} with a valid request succeeds`, { expect: { kind: 'success' } });

  const schema = op.requestSchema;
  if (schema?.type === 'object' || schema?.properties) {
    const props: Record<string, JsonSchema> = schema.properties ?? {};
    const required: string[] = schema.required ?? [];
    const obj = (base ?? {}) as Record<string, unknown>;
    const withField = (k: string, v: unknown) => ({ ...obj, [k]: v });

    if (Object.keys(props).some((k) => !required.includes(k))) {
      const all = { ...(sample(schema, { allFields: true }) as object), ...obj };
      add('happy-all-fields', `Valid request including optional fields succeeds`, { body: all, expect: { kind: 'success' } });
    }

    for (const k of required) {
      const { [k]: _omit, ...rest } = obj;
      add('missing-required', `Missing required field "${k}" is rejected`, { field: k, body: rest });
    }

    for (const [k, s] of Object.entries(props)) {
      add('wrong-type', `"${k}" with the wrong type is rejected`, { field: k, body: withField(k, wrongType(s)) });

      if (Array.isArray(s.enum)) add('invalid-enum', `"${k}" outside its allowed values is rejected`, { field: k, body: withField(k, `NOT_${String(s.enum[0]).toUpperCase()}_X`) });
      if (s.format === 'email') add('invalid-format', `"${k}" that is not an email is rejected`, { field: k, body: withField(k, 'not-an-email') });
      if (s.pattern && s.type === 'string') add('invalid-pattern', `"${k}" not matching ${s.pattern} is rejected`, { field: k, body: withField(k, 'bad-' + 'x'.repeat(Math.max(0, (s.minLength ?? 4) - 4))) });

      if (s.type === 'string') {
        if (s.minLength) {
          add('boundary-valid', `"${k}" at minimum length ${s.minLength} is accepted`, { field: k, body: withField(k, stringOfLength(s, s.minLength)), expect: { kind: 'success' } });
          add('boundary-invalid', `"${k}" one below minimum length (${s.minLength - 1}) is rejected`, { field: k, body: withField(k, stringOfLength(s, s.minLength - 1)) });
        }
        if (s.maxLength !== undefined) {
          add('boundary-valid', `"${k}" at maximum length ${s.maxLength} is accepted`, { field: k, body: withField(k, stringOfLength(s, s.maxLength)), expect: { kind: 'success' } });
          add('boundary-invalid', `"${k}" one above maximum length (${s.maxLength + 1}) is rejected`, { field: k, body: withField(k, stringOfLength(s, s.maxLength + 1)) });
        }
      }
      if (s.type === 'integer' || s.type === 'number') {
        if (s.minimum !== undefined) {
          add('boundary-valid', `"${k}" at minimum ${s.minimum} is accepted`, { field: k, body: withField(k, s.minimum), expect: { kind: 'success' } });
          add('boundary-invalid', `"${k}" below minimum (${s.minimum - 1}) is rejected`, { field: k, body: withField(k, s.minimum - 1) });
        }
        if (s.maximum !== undefined) {
          add('boundary-valid', `"${k}" at maximum ${s.maximum} is accepted`, { field: k, body: withField(k, s.maximum), expect: { kind: 'success' } });
          add('boundary-invalid', `"${k}" above maximum (${s.maximum + 1}) is rejected`, { field: k, body: withField(k, s.maximum + 1) });
        }
      }
    }
    if (schema.additionalProperties === false) add('unknown-field', 'Unknown fields are rejected', { body: withField('unexpectedField', 'x') });
  }

  if (op.secured) add('no-auth', `${op.method} ${op.path} without credentials is refused`, { auth: false, expect: { kind: 'unauthorized' } });

  if (op.pathParams.length && documents(op, 404)) {
    const pathParams = Object.fromEntries(op.pathParams.map((p) => [p.name, p.schema.format === 'uuid' ? '00000000-0000-4000-8000-000000000000' : 'does-not-exist-9f2c']));
    add('not-found', `${op.method} ${op.path} for a resource that doesn't exist returns 404`, { pathParams, expect: { kind: 'not-found' } });
  }

  // Requests that should succeed may need valid bodies even when the operation has none
  return cases.map((c) => (op.requestSchema ? c : { ...c, body: undefined }));
}

/** Read-only first, destructive last, so earlier cases never test a resource that a DELETE removed. */
const ORDER = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'];
export function generateAll(ops: Operation[]): TestCase[] {
  return [...ops].sort((a, b) => ORDER.indexOf(a.method) - ORDER.indexOf(b.method)).flatMap(generateCases);
}
