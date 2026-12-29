// Small, non-expanding XML reader for the eNSP subset. Text editors splice
// only the selected attribute values and leave the other source bytes alone.
const entities = { amp: '&', lt: '<', gt: '>', apos: "'", quot: '"' }
function decode(text) {
  return text.replace(/&(amp|lt|gt|apos|quot|#x[\da-fA-F]+|#\d+);/gu, (_, name) => {
    if (name[0] !== '#') return entities[name]
    return String.fromCodePoint(name.startsWith('#x') ? parseInt(name.slice(2), 16) : Number(name.slice(1)))
  })
}
function encode(value, quote) {
  const text = String(value).replace(/&/gu, '&amp;').replace(/</gu, '&lt;').replace(/>/gu, '&gt;')
  return quote === "'" ? text.replace(/'/gu, '&apos;') : text.replace(/"/gu, '&quot;')
}

export function* topologyTags(text, names) {
  const token = /<!--[\s\S]*?-->|<!\[CDATA\[[\s\S]*?\]\]>|<\?[\s\S]*?\?>|<(\/?)([\w:.-]+)(?:[^<>"']|"[^"]*"|'[^']*')*>/uy
  const attr = /\s+([\w:.-]+)\s*=\s*(["'])(.*?)\2/suy
  for (let offset = 0; ; ) {
    const start = text.indexOf('<', offset)
    if (start < 0) break
    token.lastIndex = start
    const match = token.exec(text)
    if (!match) throw Error('Unsupported or malformed topology XML (no DTD or entity declarations)')
    offset = token.lastIndex
    const [raw, closing, name] = match
    if (!name || !names.includes(name)) continue
    const attrs = Object.create(null), spans = Object.create(null)
    if (!closing) {
      let position = name.length + 1
      while (position < raw.length) {
        attr.lastIndex = position
        const part = attr.exec(raw)
        if (!part) break
        const [, key, quote, value] = part
        if (Object.hasOwn(attrs, key)) throw Error('duplicate XML attribute ' + key)
        attrs[key] = decode(value)
        position = attr.lastIndex
        spans[key] = { start: position - 1 - value.length, end: position - 1, quote }
      }
      if (!/^\s*\/?>$/u.test(raw.slice(position))) throw Error('Malformed topology XML attribute on ' + name)
    }
    yield { raw, start, end: offset, name, closing: !!closing, empty: raw.endsWith('/>'), attrs, spans }
  }
}

export function setAttribute({ raw, spans }, key, value) {
  const span = spans[key]
  if (!span) return raw.replace(/\s*\/?>$/u, tail => ` ${key}="${encode(value, '"')}"${tail}`)
  return raw.slice(0, span.start) + encode(value, span.quote) + raw.slice(span.end)
}

export function editDeviceTags(text, edit) {
  const parts = []
  let offset = 0
  for (const tag of topologyTags(text, ['dev'])) {
    if (tag.closing) continue
    parts.push(text.slice(offset, tag.start), edit(tag, tag.attrs))
    offset = tag.end
  }
  parts.push(text.slice(offset))
  return parts.join('')
}
