import { spawnSync } from 'node:child_process'
import { readdirSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('../', import.meta.url))
const tests = readdirSync(new URL('../test/', import.meta.url))
  .filter(name => name.endsWith('.test.mjs'))
  .sort()
  .map(name => 'test/' + name)

for (const args of [['test/mcp-smoke.mjs'], ['--test', ...tests]]) {
  const run = spawnSync(process.execPath, args, { cwd: root, stdio: 'inherit', windowsHide: true })
  if (run.error) throw run.error
  if (run.status !== 0) process.exit(run.status ?? 1)
}
