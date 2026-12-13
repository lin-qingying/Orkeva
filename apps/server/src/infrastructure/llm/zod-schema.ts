import type { z } from 'zod';

/**
 * Clean recursive Zod -> JSON Schema converter for LLM function-calling tool definitions.
 */
export function zodToJsonSchema(schema: z.ZodTypeAny): Record<string, unknown> {
  const def = (schema as unknown as { _def?: Record<string, unknown> })._def;
  if (!def) return { type: 'object' };

  const typeName = def.typeName as string | undefined;

  if (typeName === 'ZodOptional' || typeName === 'ZodNullable' || typeName === 'ZodDefault') {
    const inner = def.innerType as z.ZodTypeAny;
    const base = zodToJsonSchema(inner);
    if (typeName === 'ZodDefault' && typeof def.defaultValue === 'function') {
      base.default = (def.defaultValue as () => unknown)();
    }
    return base;
  }

  if (typeName === 'ZodString') return { type: 'string' };
  if (typeName === 'ZodNumber') return { type: 'number' };
  if (typeName === 'ZodBoolean') return { type: 'boolean' };

  if (typeName === 'ZodEnum') {
    return { type: 'string', enum: def.values as string[] };
  }

  if (typeName === 'ZodLiteral') {
    return { const: def.value };
  }

  if (typeName === 'ZodArray') {
    return {
      type: 'array',
      items: zodToJsonSchema(def.type as z.ZodTypeAny),
    };
  }

  if (typeName === 'ZodRecord') {
    return {
      type: 'object',
      additionalProperties: zodToJsonSchema(def.valueType as z.ZodTypeAny),
    };
  }

  if (typeName === 'ZodObject') {
    const shapeFn = def.shape as (() => Record<string, z.ZodTypeAny>) | undefined;
    const shape = shapeFn ? shapeFn() : {};
    const properties: Record<string, unknown> = {};
    const required: string[] = [];

    for (const [key, fieldSchema] of Object.entries(shape)) {
      properties[key] = zodToJsonSchema(fieldSchema);
      const fieldDef = (fieldSchema as unknown as { _def?: { typeName?: string } })._def;
      if (fieldDef?.typeName !== 'ZodOptional' && fieldDef?.typeName !== 'ZodDefault') {
        required.push(key);
      }
    }

    return {
      type: 'object',
      properties,
      ...(required.length > 0 ? { required } : {}),
    };
  }

  return { type: 'object' };
}
