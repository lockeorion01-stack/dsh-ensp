import { mkdtemp, mkdir, rm, readFile, writeFile, lstat } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { tmpdir } from 'node:os'
import { resolve, join, relative, isAbsolute, sep } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { spawn, spawnSync } from 'node:child_process'
import { once } from 'node:events'
import { createInterface } from 'node:readline'
import assert from 'node:assert/strict'
import { supportedDshVersions } from './dsh-versions.mjs'
import { createContentManifest, checkInstalled } from '../lib/installation-integrity.js'
const root=fileURLToPath(new URL('../',import.meta.url))
const manifest=JSON.parse(await readFile(join(root,'package.json'),'utf8'))
const npm=process.platform==='win32'?'npm.cmd':'npm'
const offline=process.argv.includes('--offline')
function run(command,args,cwd){
  const npmEntry=command===npm&&process.env.npm_execpath
  const r=spawnSync(npmEntry?process.execPath:command,npmEntry?[npmEntry,...args]:args,
    {cwd,encoding:'utf8',shell:!npmEntry&&process.platform==='win32'&&command===npm,windowsHide:true,timeout:180000})
  if(r.status!==0)throw Error(r.error?.message??(r.stdout+r.stderr))
  return r.stdout
}

async function verifyMcpStdio(pkg, workspace, cliRef) {
  const child = spawn(process.execPath, [join(pkg, 'bin/dsh-ensp-mcp.mjs'), '--workspace', workspace], {
    stdio: ['pipe', 'pipe', 'inherit'], windowsHide: true,
  })
  const exited = once(child, 'close')
  exited.catch(() => {})
  child.stdin.on('error', () => {}) // Read EOF or the child exit status if startup fails.
  const lines = createInterface({ input: child.stdout, crlfDelay: Infinity })
  const replies = lines[Symbol.asyncIterator]()
  const timeout = setTimeout(() => child.kill(), 10000)
  let id = 0
  const send = message => child.stdin.write(JSON.stringify({ jsonrpc: '2.0', ...message }) + '\n')
  async function call(method, params) {
    send({ id: ++id, method, params })
    const reply = await replies.next()
    assert.equal(reply.done, false, `MCP stdio closed during ${method}`)
    const message = JSON.parse(reply.value)
    assert.equal(message.id, id)
    assert.ok(message.result, JSON.stringify(message.error))
    return message.result
  }
  try {
    const protocolVersion = '2025-11-25'
    const init = await call('initialize', { protocolVersion, capabilities: {}, clientInfo: { name: 'package-verifier', version: '1' } })
    assert.equal(init.serverInfo.name, 'dsh-ensp-fusion')
    assert.equal(init.protocolVersion, protocolVersion)
    send({ method: 'notifications/initialized' })
    assert.equal((await call('tools/list')).tools.length, 19)
    const topology = await call('tools/call', { name: 'ensp_topo', arguments: { action: 'list', topology_path: 'router-pair.topo' } })
    assert.equal(topology.isError, false)
    assert.deepEqual(JSON.parse(topology.content[0].text), topology.structuredContent)
    assert.equal(topology.structuredContent.devices.length, 2)
    const refArgs = JSON.parse(await readFile(join(pkg, 'examples/ref-ospf-commands.json'), 'utf8'))
    const reference = await call('tools/call', { name: 'ensp_ref', arguments: refArgs })
    assert.equal(reference.isError, false)
    assert.deepEqual(reference.structuredContent.matches, cliRef.matches)
    assert.match(init.instructions, /ensp_ref.*action=commands/u)
    child.stdin.end()
    assert.equal((await exited)[0], 0)
  } finally {
    clearTimeout(timeout)
    lines.close()
    child.stdin.destroy()
    if (child.exitCode === null && child.signalCode === null) child.kill()
    await exited.catch(() => {})
  }
}

const temp=await mkdtemp(join(tmpdir(),'ensp-fusion-package-'))
try{
  const metadata=JSON.parse(run(npm,['pack','--ignore-scripts','--json','--pack-destination',temp],root))[0]
  assert.ok(metadata.files.every(file=>!/(?:^|\/)__pycache__\/|\.py[co]$/iu.test(file.path)), 'Python bytecode and cache directories must not be distributed')
  for(const file of ['index.js','base.js','LICENSE','LICENSE-MIT','upstream/lizi600jin/LICENSE','test/fixtures/minimal.topo','lib/bridge.py','lib/usg-health.js','requirements-windows.lock.txt','bin/ensp-fusion-accept.mjs','bin/ensp-fusion-doctor.mjs','CHANGELOG.md','CONTRIBUTING.md',`docs/releases/${manifest.version}.zh-CN.md`,'docs/KNOWN-ISSUES.zh-CN.md','docs/GITHUB-RELEASE.zh-CN.md'])assert.ok(metadata.files.some(f=>f.path===file),file)
  run('tar',['-xf',join(temp,metadata.filename),'-C',temp],temp)
  const pkg=join(temp,'package')
  const packedPaths=new Set(metadata.files.map(file=>file.path))
  const sourceManifest=await createContentManifest(root)
  assert.deepEqual(new Set(sourceManifest.files.map(file=>file.path)),packedPaths,'install manifest must match npm pack')
  const verification=await checkInstalled({manifest:sourceManifest,installedRoot:pkg})
  assert.equal(verification.ok,true,JSON.stringify(verification.differences))
  function packedPath(path){
    assert.equal(typeof path,'string','package target must be a string')
    assert.ok(path.length&&!/[\\\0]/u.test(path),'package target must be a relative forward-slash path')
    const target=resolve(pkg,path),rel=relative(pkg,target)
    assert.ok(rel&&rel!=='..'&&!rel.startsWith('..'+sep)&&!isAbsolute(rel),`package target escapes root: ${path}`)
    return {target,rel:rel.split(sep).join('/')}
  }
  for(const file of metadata.files){
    const {target,rel}=packedPath(file.path)
    assert.ok((await lstat(target)).isFile(),`unpacked file missing or not a regular file: ${rel}`)
    const bytes=await readFile(target),source=await readFile(resolve(root,rel))
    assert.equal(bytes.length,file.size,`unpacked size differs: ${rel}`)
    const digest=data=>createHash('sha256').update(data).digest('hex')
    assert.equal(digest(bytes),digest(source),`unpacked content differs from source: ${rel}`)
  }
  function targets(value){return typeof value==='string'?[value]:value&&typeof value==='object'?Object.values(value).flatMap(targets):[]}
  const entrypoints=[...new Set([...targets(manifest.exports),...targets(manifest.bin),manifest.dsh.bundle.patch])]
  for(const path of entrypoints){
    const {target,rel}=packedPath(path)
    assert.ok(packedPaths.has(rel),`declared entrypoint is not packed: ${path}`)
    assert.ok((await lstat(target)).isFile()&&(await readFile(target)).length>0,`declared entrypoint is empty or missing: ${path}`)
  }
  const bundleIcon = packedPath(manifest.icon)
  assert.ok(packedPaths.has(bundleIcon.rel) && (await lstat(bundleIcon.target)).size > 0,
    'Declared DSH bundle icon is missing or empty')
  // Offline scenario generation must work before installing the SDK dependencies.
  const scenarioDir=join(temp,'offline-scenario')
  run(process.execPath,[join(pkg,'bin/dsh-ensp-lab.mjs'),'scenario','--id','ospf-single','--out',scenarioDir],temp)
  const scenarioPlan=JSON.parse(await readFile(join(scenarioDir,'cli-plan.json'),'utf8'))
  assert.equal(scenarioPlan.dry_run,true)
  assert.equal(scenarioPlan.devices.length,3)
  assert.ok(scenarioPlan.devices.every(device=>device.save===false))
  // Use the README's empty-directory install inside an unrelated parent project.
  const parentManifest=JSON.stringify({name:'unrelated-parent',private:true})
  await writeFile(join(temp,'package.json'),parentManifest)
  const consumer=join(temp,'consumer')
  await mkdir(consumer)
  run(npm,['install','--prefix','.','--omit=dev','--ignore-scripts','--no-audit','--no-fund',...(offline?['--offline']:[]),'file:../'+metadata.filename],consumer)
  assert.equal(await readFile(join(temp,'package.json'),'utf8'),parentManifest)
  await assert.rejects(lstat(join(temp,'node_modules')),{code:'ENOENT'})
  await assert.rejects(lstat(join(temp,'package-lock.json')),{code:'ENOENT'})
  const installed=join(consumer,'node_modules',manifest.name)
  const consumerVerification=await checkInstalled({manifest:sourceManifest,installedRoot:installed})
  assert.equal(consumerVerification.ok,true,JSON.stringify(consumerVerification.differences))
  const sdk=JSON.parse(await readFile(join(consumer,'node_modules/@deepseek-ai/dsh-tools/package.json'),'utf8'))
  assert.ok(supportedDshVersions.includes(sdk.version),`unverified consumer SDK: ${sdk.version}`)
  assert.equal(run(process.execPath,[join(installed,manifest.bin['ensp-fusion-mcp']),'--version'],consumer).trim(),manifest.version)
  assert.equal(JSON.parse(run(process.execPath,[join(installed,manifest.bin['ensp-fusion']),'tools'],consumer)).length,19)
  await writeFile(join(pkg,'package-lock.json'),await readFile(resolve(root,'package-lock.json')))
  run(npm,['ci','--ignore-scripts','--no-audit',...(offline?['--offline']:[])],pkg)
  const tools=JSON.parse(run(process.execPath,[join(pkg,'bin/ensp-fusion.mjs'),'tools'],temp));assert.equal(tools.length,19)
  const cliRef = JSON.parse(run(process.execPath, [join(pkg, 'bin/ensp-fusion.mjs'), 'call', 'ensp_ref',
    join(pkg, 'examples/ref-ospf-commands.json')], temp))
  assert.equal(cliRef.status, 'matched')
  assert.deepEqual(cliRef.matches.map(item => item.id), ['ospf-single'])
  const scenarioPreview=JSON.parse(run(process.execPath,[join(pkg,'bin/ensp-fusion.mjs'),'call','ensp_cli',join(scenarioDir,'cli-plan.json'),scenarioDir],temp))
  assert.equal(scenarioPreview.ok,true)
  await mkdir(join(temp,'lab'))
  const result=JSON.parse(run(process.execPath,[join(pkg,'bin/ensp-fusion.mjs'),'call','ensp_build',join(pkg,'examples/build-router-pair.json'),join(temp,'lab')],temp));assert.equal(result.ok,true)
  const xml=await readFile(join(temp,'lab/router-pair.topo'),'utf8');assert.ok(xml.includes('name="R1"'))
  const scenarioBuild=JSON.parse(run(process.execPath,[join(pkg,'bin/ensp-fusion.mjs'),'call','ensp_build',join(pkg,'examples/build-scenario.json'),join(temp,'lab')],temp))
  assert.equal(scenarioBuild.ok,true)
  assert.equal(JSON.parse(scenarioBuild.data).summary.devices,3)
  assert.match(run(process.execPath,[join(pkg,'bin/ensp-fusion-doctor.mjs'),'--help'],temp),/Read-only/u)
  const acceptance=join(temp,'acceptance.json')
  await writeFile(acceptance,JSON.stringify({version:1,deadline_ms:10000,steps:[{name:'native-client',tool:'ensp_build',args:{output_path:'client.topo',devices:[{name:'Client',model:'Client',options:{pc:{ip:'10.77.0.10',dns:'10.77.0.100'}}}]}}]}))
  const accepted=JSON.parse(run(process.execPath,[join(pkg,'bin/ensp-fusion-accept.mjs'),'run',acceptance,join(temp,'lab'),'runs/nested'],temp))
  assert.equal(accepted.status,'PASS');assert.equal(JSON.parse(await readFile(join(accepted.run_dir,'summary.json'),'utf8')).ok,true)
  assert.match(await readFile(join(temp,'lab/client.topo'),'utf8'),/interfacename="Ethernet" count="1"/u)
  const evidenceFile=join(temp,'business-evidence.json')
  await writeFile(evidenceFile,JSON.stringify({version:1,kind:'stability',samples:[{completed:true,transmitted:5,received:5,loss_percent:0}]}))
  assert.equal(JSON.parse(run(process.execPath,[join(pkg,'bin/ensp-fusion-accept.mjs'),'assess',evidenceFile],temp)).status,'PASS')
  const packagedRecovery=JSON.parse(run(process.execPath,['--input-type=module','-e',`import {recoverAcceptance} from ${JSON.stringify(new URL('lib/acceptance-recovery.js',pathToFileURL(pkg+'/')).href)};console.log(JSON.stringify({available:typeof recoverAcceptance==='function'}))`],temp))
  assert.equal(packagedRecovery.available,true)
  await verifyMcpStdio(pkg, join(temp, 'lab'), cliRef)
  console.log(JSON.stringify({ok:true,offline,files:metadata.files.length,hashVerifiedFiles:metadata.files.length,entrypoints:entrypoints.length,packedBytes:metadata.size,unpackedBytes:metadata.unpackedSize,toolCount:tools.length,consumerSdk:sdk.version,checks:['licenses and release documentation','unpacked file sizes and source SHA256','all exports, CLI and bundle entrypoints present and nonempty','isolated install in an empty subdirectory without changing the parent project', 'consumer install without dev dependencies or lockfile','locked clean install','CLI external cwd','topology generation','packaged acceptance runner','packaged business evidence assessment','packaged interrupted recovery module','native Client Ethernet and DNS','doctor help','MCP stdio handshake, tool discovery and structured topology result','packaged offline VRP lookup through CLI and MCP']},null,2))
}finally{await rm(temp,{recursive:true,force:true})}
