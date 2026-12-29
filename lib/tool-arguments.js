// Public tool schemas are the normalized JSON Schema subset emitted by DSH.
// Never echo argument values or unrecognized keys (they can contain credentials).
import { validateCliMode } from './cli-plan.js'

export function validateToolArguments(value, schema, path = 'args', { references = false } = {}) {
  if (references && typeof value === 'string' && /^\$\{[^}]+\}$/u.test(value)) return
  for (const union of ['anyOf', 'oneOf']) {
    if (!schema[union]) continue
    const matches = schema[union].filter(branch => {
      try { validateToolArguments(value, branch, path, { references }); return true }
      catch { return false }
    })
    if (!matches.length || (union === 'oneOf' && matches.length !== 1)) {
      throw Error(`${path}: no unambiguous ${union} match`)
    }
  }
  const type = schema.type
  const valid = type === undefined || (type === 'object' ? value !== null && typeof value === 'object' && !Array.isArray(value)
    : type === 'array' ? Array.isArray(value) : type === 'integer' ? Number.isSafeInteger(value)
    : type === 'number' ? typeof value === 'number' && Number.isFinite(value)
    : type === 'null' ? value === null : typeof value === type)
  if (!valid) throw Error(`${path}: expected ${type}`)
  const dynamic = references && typeof value === 'string' && value.includes('${')
  if (schema.enum && !dynamic && !schema.enum.includes(value)) throw Error(`${path}: invalid enum value`)
  if (type === 'object') {
    for (const key of schema.required ?? []) {
      if (!Object.hasOwn(value, key)) throw Error(`${path}.${key}: missing required property`)
    }
    for (const [key, item] of Object.entries(value)) {
      const known = Object.hasOwn(schema.properties ?? {}, key)
      const child = known ? schema.properties[key] : schema.additionalProperties
      if (child === false) throw Error(`${path}: unknown property`)
      if (child && typeof child === 'object') validateToolArguments(item, child, known ? path + '.' + key : path, { references })
    }
  }
  if (type === 'array') {
    if (schema.minItems !== undefined && value.length < schema.minItems) throw Error(`${path}: too few items`)
    if (schema.maxItems !== undefined && value.length > schema.maxItems) throw Error(`${path}: too many items`)
    if (schema.items) value.forEach((v, i) => validateToolArguments(v, schema.items, `${path}[${i}]`, { references }))
  }
}

export function validateRegisteredArguments(name, args, schema, path = 'args', options = {}) {
  validateToolArguments(args, { additionalProperties: false, ...schema }, path, options)
  if (name === 'ensp_cli') validateCliMode(args, options)
}
