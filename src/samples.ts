import type { JsonSchema } from './types.js';

/** Produce a string of exactly `len` characters that still satisfies the schema's format / pattern. */
export function stringOfLength(schema: JsonSchema, len: number): string {
  if (schema.format === 'email') {
    const domain = '@example.com';
    return 'a'.repeat(Math.max(1, len - domain.length)) + domain;
  }
  const ch = schema.pattern && /A-Z/.test(schema.pattern) ? 'A' : schema.pattern && /0-9/.test(schema.pattern) && !/a-z/i.test(schema.pattern) ? '1' : 'a';
  return ch.repeat(Math.max(0, len));
}

/** A valid value for a schema: example > default > enum > constraints-aware generation. */
export function sample(schema: JsonSchema = {}, { allFields = false } = {}): unknown {
  if (schema.example !== undefined) return schema.example;
  if (schema.default !== undefined) return schema.default;
  if (Array.isArray(schema.enum) && schema.enum.length) return schema.enum[0];
  if (schema.allOf) return Object.assign({}, ...schema.allOf.map((s: JsonSchema) => sample(s, { allFields })));
  if (schema.oneOf || schema.anyOf) return sample((schema.oneOf ?? schema.anyOf)[0], { allFields });

  switch (schema.type ?? (schema.properties ? 'object' : 'string')) {
    case 'string': {
      const fmt: Record<string, string> = {
        email: 'qa.agent@example.com',
        'date-time': '2026-01-15T10:30:00Z',
        date: '2026-01-15',
        uuid: '3fa85f64-5717-4562-b3fc-2c963f66afa6',
        uri: 'https://example.com',
      };
      if (schema.format && fmt[schema.format]) return fmt[schema.format];
      const len = Math.max(schema.minLength ?? 0, Math.min(schema.maxLength ?? 8, 8));
      return stringOfLength(schema, len || 1);
    }
    case 'integer':
    case 'number': {
      const min = schema.minimum ?? (schema.exclusiveMinimum !== undefined ? Number(schema.exclusiveMinimum) + 1 : undefined);
      const max = schema.maximum;
      if (min !== undefined) return min;
      if (max !== undefined) return Math.min(1, max);
      return 1;
    }
    case 'boolean':
      return true;
    case 'array':
      return [sample(schema.items ?? {}, { allFields })].slice(0, Math.max(1, schema.minItems ?? 1));
    case 'object': {
      const out: Record<string, unknown> = {};
      const required: string[] = schema.required ?? [];
      for (const [k, v] of Object.entries<JsonSchema>(schema.properties ?? {})) {
        if (required.includes(k) || allFields) out[k] = sample(v, { allFields });
      }
      return out;
    }
    default:
      return null;
  }
}

/** A value of the wrong JSON type for this schema. */
export function wrongType(schema: JsonSchema): unknown {
  switch (schema.type) {
    case 'string': return 12345;
    case 'integer':
    case 'number': return 'not-a-number';
    case 'boolean': return 'yes';
    case 'array': return { not: 'an array' };
    case 'object': return 'not-an-object';
    default: return null;
  }
}
