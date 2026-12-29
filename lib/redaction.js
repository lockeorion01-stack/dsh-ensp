// Shared at artifact/tool boundaries. Transport keeps raw evidence internally
// so parsing and assertions are evaluated before presentation is sanitized.
export function scrubSensitiveText(value) {
  return String(value)
    .replace(/(^\s*(?:(?:local-user|snmp-agent|radius-server|hwtacacs-server|authentication|ospf|isis|ike|ipsec|nqa|ntp-service|bgp)\b[^\r\n]*?\b)?(?:password|cipher|secret|community|private-key|pre-shared-key|authentication-key|shared-key)\s+)[^\r\n]*/gimu, '$1[REDACTED]')
    .replace(/\b((?:https?|ftp):\/\/)[^\s/@:]+:[^\s/@]+@/giu, '$1[REDACTED]@')
    .replace(/^(\s*(?:authorization|proxy-authorization|cookie|set-cookie)\s*:\s*).*$/gimu, '$1[REDACTED]')
}

export function createRedactor(secrets = [], { configuration = true } = {}) {
  const values = [...new Set(secrets.filter(value => typeof value === 'string' && value.length)
    .flatMap(value => [value, JSON.stringify(value).slice(1, -1)]))].sort((a, b) => b.length - a.length)
  const pattern = values.length ? new RegExp(values.map(value => value.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')).join('|'), 'gu') : null
  return value => {
    const text = String(value ?? '')
    const cleaned = pattern ? text.replace(pattern, '[REDACTED]') : text
    return configuration ? scrubSensitiveText(cleaned) : cleaned
  }
}

const secretField = /^(?:password|passwords|new_password|newPassword|token|authorization|secret|api_key|apiKey|reply)$/iu
const tableRow = item => item && typeof item === 'object' && !Array.isArray(item) && Object.hasOwn(item, 'value')

export function credentialValues(value) {
  if (!value || typeof value !== 'object') return []
  return Object.entries(value).flatMap(([key, item]) => {
    if (secretField.test(key)) return (Array.isArray(item) ? item : [item]).filter(v => typeof v === 'string')
    const nested = credentialValues(item)
    if (key === 'credentials' && Array.isArray(item)) {
      for (const row of item) {
        if (tableRow(row) && ['string', 'number'].includes(typeof row.value)) nested.push(String(row.value))
      }
    }
    return nested
  })
}

export function redactValue(value, redact = createRedactor()) {
  if (typeof value === 'string') return redact(value)
  if (Array.isArray(value)) return value.map(item => redactValue(item, redact))
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([key, item]) => {
    if (secretField.test(key)) return [key, '[REDACTED]']
    if (key === 'credentials' && Array.isArray(item)) {
      return [key, item.map(row => tableRow(row)
        ? { ...redactValue(row, redact), value: '[REDACTED]' } : redactValue(row, redact))]
    }
    return [key, redactValue(item, redact)]
  }))
  return value
}

// Sanitize the payload before serializing it. Replacing characters in serialized
// JSON can break syntax or turn a boolean, a key or a schema enum into text.
export function redactResult(value, redact) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return redactValue(value, redact)
  const { data, execution, ...body } = value
  const result = redactValue(body, redact)
  if (Object.hasOwn(value, 'data')) {
    let payload = data, json = false
    if (typeof data === 'string' && /^\s*[{[]/u.test(data)) {
      try { payload = JSON.parse(data); json = true } catch { /* malformed evidence remains opaque */ }
    }
    const safe = redactValue(payload, redact)
    result.data = json ? JSON.stringify(safe) : safe
  }
  if (execution) {
    const safe = redactValue(execution, redact)
    // Only restore fixed protocol values and generated identifiers. Arbitrary
    // evidence, error text and task details still go through the redactor.
    for (const [key, choices] of Object.entries({
      status: ['success','failed','partial','inconclusive','cancelled','unconfirmed'],
      operation_verification: ['dispatched','confirmed','unconfirmed'],
      business_verification: ['pass','fail','inconclusive','not_requested'],
      assertion_verification: ['pass','fail','inconclusive'],
      verification_scope: ['host-service-probes','provided-lldp-observations','declared-command-assertions'],
    })) {
      if (choices.includes(execution[key])) safe[key] = execution[key]
    }
    if (/^[0-9a-f]{64}$/u.test(execution.build_fingerprint)) safe.build_fingerprint = execution.build_fingerprint
    if (/^ensp_[a-z_]+$/u.test(execution.tool)) safe.tool = execution.tool
    for (const key of ['operation_id', 'parent_operation_id']) {
      if (/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/u.test(execution[key])) safe[key] = execution[key]
    }
    result.execution = safe
  }
  return result
}
