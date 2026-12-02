import { readFileSync } from 'node:fs'
import { historicalVrpProfiles } from './compatibility.js'

const catalog = JSON.parse(readFileSync(new URL('./vrp-command-catalog.json', import.meta.url), 'utf8'))
const profiles = historicalVrpProfiles()
const modelAliases = { USG6000V1: 'USG6000V', 'S5700-28C-HI': 'S5700' }

function normalizeTerms(text) {
  return (text.normalize('NFKC').toLowerCase().match(/[a-z]+|[0-9]+|\p{Script=Han}+/gu) ?? []).join(' ')
}

const index = catalog.entries.map(entry => ({
  entry,
  topics: [entry.id, entry.title, ...entry.keywords].map(normalizeTerms),
  commands: [...entry.commands, ...entry.verify]
    .map(command => normalizeTerms(command.split('<', 1)[0]))
    .filter(command => command.includes(' ')),
}))

function rank(query, topic, { entry, topics, commands }) {
  if (topics.includes(query) || topics.includes(topic)) return 1000
  let score = 0
  for (const command of commands) {
    if (query === command || query.startsWith(command + ' ')) {
      score = Math.max(score, 500 + command.length + (entry.view === 'user' ? 1 : 0))
    }
  }
  return score
}

function readTerm(value, field, maxLength) {
  if (value === undefined && field !== 'query') return undefined
  if (typeof value !== 'string' || !value.trim() || value.length > maxLength || /[\p{Cc}\p{Cf}]/u.test(value)) {
    throw new Error('ensp_ref commands needs a non-empty ' + field + ' of at most ' + maxLength + ' characters')
  }
  return value.trim()
}

export function prepareReferenceRequest(args) {
  const action = args.action ?? 'document'
  if (action === 'document') {
    if (['query', 'model', 'firmware'].some(key => args[key] !== undefined)) {
      throw new Error('ensp_ref query, model and firmware require action=commands')
    }
    if (typeof args.path !== 'string' || !args.path.trim()) {
      throw new Error('reference file must be a non-empty string')
    }
    return { action }
  }
  if (action !== 'commands') throw new Error('unknown ensp_ref action')
  if (['path', 'out', 'preview_chars', 'allow_overwrite'].some(key => args[key] !== undefined)) {
    throw new Error('ensp_ref commands does not accept document conversion parameters')
  }
  const query = normalizeTerms(readTerm(args.query, 'query', 160))
  if (!query) throw new Error('ensp_ref commands query must contain a keyword or command')
  const suppliedModel = readTerm(args.model, 'model', 64)?.normalize('NFKC').toUpperCase().replace(/^HUAWEI +/u, '')
  const model = Object.hasOwn(modelAliases, suppliedModel) ? modelAliases[suppliedModel] : suppliedModel
  const firmware = readTerm(args.firmware, 'firmware', 64)?.normalize('NFKC').toUpperCase()
  if (firmware && !model) throw new Error('ensp_ref commands firmware requires model')
  return { action, query, model, firmware }
}

export function lookupVrpCommands({ query, model, firmware }) {
  const profile = profiles.find(item => item.model === model && item.software === firmware)
  let firmwareStatus = 'model_required'
  if (model) firmwareStatus = firmware ? (profile ? 'recognized' : 'unverified') : 'version_required'

  const topic = query.replace(/^(?:请问|请|如何|怎么|怎样|配置|查询|查找|查看) */u, '')
    .replace(/^(?:配置|查询|查找|查看) */u, '')
    .replace(/ *(?:的)?(?:配置)?(?:命令|指令|怎么配)$/u, '')
  const ranked = index.map(item => ({ ...item, score: rank(query, topic, item) }))
  const best = Math.max(...ranked.map(item => item.score))
  // Select the topic before applying model/firmware filters. A specific
  // mismatched result should never be replaced by a broader configuration.
  const topics = best > 0 ? ranked.filter(item => item.score === best).map(item => item.entry) : []
  const forModel = topics.filter(entry => !model || entry.models.includes(model))
  const forFirmware = forModel.filter(entry => !entry.firmware || !firmware || entry.firmware === firmware)

  let status = 'matched'
  const notes = []
  if (topics.length === 0) {
    status = 'not_found'
    notes.push('未收录该关键词或命令。可以换用协议名、功能名或完整命令前缀查询。')
  } else if (forModel.length === 0) {
    status = 'model_mismatch'
    const models = [...new Set(topics.flatMap(entry => entry.models))]
    notes.push('该主题目前收录的机型为 ' + models.join('、') + '。')
  } else if (forFirmware.length === 0) {
    status = 'firmware_mismatch'
    const versions = [...new Set(forModel.map(entry => entry.firmware))]
    notes.push('该主题的模板适用于 ' + versions.join('、') + '。')
  }

  if (status === 'matched') {
    notes.push('view 表示执行模板前的起始视图。system 对应 ensp_cli 的 system_view:true，user 对应用户视图。按拓扑替换尖括号占位符，再用 ensp_cli dry_run:true 预览。')
    if (!firmware && forFirmware.some(entry => entry.firmware)) {
      notes.push('带有 firmware 的模板只适用于列出的软件版本。查到实际版本后重新查询。')
    }
  }
  if (firmwareStatus !== 'recognized') {
    notes.push('可读取 display version 获取实际机型和完整 V…R…C… 软件版本，再带上 model 和 firmware 查询。')
  }
  if (status !== 'matched' || forFirmware.some(entry => !profile || !entry.observed_models?.includes(model))) {
    notes.push('用设备对应视图的交互式 ? 和只读回显核对语法，再按实验要求验证配置和业务。')
  }

  return {
    ok: true,
    action: 'commands',
    status,
    catalog_version: catalog.version,
    ...(model && { model }),
    ...(firmware && { firmware }),
    firmware_status: firmwareStatus,
    matches: forFirmware.map(({ keywords, observed_models, sources, ...entry }) => ({
      ...entry,
      evidence: profile && observed_models?.includes(model) ? 'historical' : 'reference',
      sources: sources.map(source => catalog.sources[source]),
    })),
    notes,
  }
}
