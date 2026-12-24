// Test the distributed bundle with a fresh installation of each host's services.
// Keep the extracted plugin outside all host node_modules to catch peer leaks.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { dshHosts } from './dsh-versions.mjs'

const root = fileURLToPath(new URL('../', import.meta.url))
const npm = process.env.npm_execpath
assert.ok(npm, 'Run with npm run check:dsh:matrix')
const services = [
  'dsh-app-boot', 'dsh-tools', 'dsh-skill', 'dsh-system-prompt',
  'dsh-tool-registry-native', 'dsh-session-data', 'dsh-session-projection',
]
const offline = process.argv.includes('--offline')

function hostDependencies(version, { cordis, plugins, schema }) {
  return {
    ...Object.fromEntries(services.map(name => ['@deepseek-ai/' + name, version])),
    '@deepseek-ai/cordis': cordis,
    '@deepseek-ai/cordis-plugin-group': plugins,
    '@deepseek-ai/cordis-plugin-include': plugins,
    '@deepseek-ai/cordis-plugin-loader': plugins,
    '@deepseek-ai/schemastery': schema,
  }
}

function run(cwd, command, args) {
  const result = spawnSync(command, args, { cwd, encoding: 'utf8', windowsHide: true, timeout: 180000 })
  if (result.error) throw result.error
  if (result.status !== 0) throw Error(result.stderr || result.stdout || `${command} exited with ${result.status}`)
  return result.stdout
}

const temp = await mkdtemp(join(tmpdir(), 'ensp-dsh-matrix-'))
try {
  const [pack] = JSON.parse(run(root, process.execPath, [npm, 'pack', '--ignore-scripts', '--json', '--pack-destination', temp]))
  run(temp, 'tar', ['-xf', pack.filename])
  for (const [version, host] of Object.entries(dshHosts)) {
    const dir = join(temp, version)
    await mkdir(dir)
    const dependencies = hostDependencies(version, host)
    await writeFile(join(dir, 'package.json'), JSON.stringify({ name: 'ensp-test-host', private: true, version, dependencies }))
    run(dir, process.execPath, [npm, 'install', '--ignore-scripts', '--no-audit', '--no-fund', offline ? '--offline' : '--prefer-online'])
    const output = join(dir, 'report.json')
    const result = spawnSync(process.execPath, [
      '--expose-internals', join(root, 'scripts/check-dsh-host.mjs'),
      '--host-modules', join(dir, 'node_modules'), '--plugin-root', join(temp, 'package'), '--output', output,
    ], { cwd: dir, encoding: 'utf8', windowsHide: true, timeout: 60000 })
    if (result.error) throw result.error
    const report = JSON.parse(await readFile(output, 'utf8').catch(error => {
      if (error.code === 'ENOENT' && result.stderr) throw Error(result.stderr)
      throw error
    }))
    assert.ok(result.status === 0 && report.ok, `DSH ${version}: ${report.error || result.stderr || result.status}`)
    assert.equal(report.runtime, version)
    assert.equal(report.peers['@deepseek-ai/schemastery'], dependencies['@deepseek-ai/schemastery'])
    assert.equal(report.version, pack.version)
    console.log(`PASS ${pack.name}@${pack.version} / DSH ${version} / schemastery ${report.peers['@deepseek-ai/schemastery']} / ${report.checks.length} checks`)
  }
} finally {
  await rm(temp, { recursive: true, force: true, maxRetries: 3 })
}
