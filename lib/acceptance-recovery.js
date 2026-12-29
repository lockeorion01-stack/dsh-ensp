import {open,readFile,writeFile,rename,unlink,realpath} from 'node:fs/promises'
import {join,resolve,basename,relative,isAbsolute} from 'node:path'
import {randomUUID} from 'node:crypto'
import {acceptancePlanHash,expandAcceptanceReferences,operationOk,stopUnconfirmed,validateAcceptancePlan} from './acceptance-runner.js'
import {createRedactor,credentialValues,redactResult} from './redaction.js'
import {createExecutionControl} from './execution-control.js'

function alive(pid){
 if(!Number.isInteger(pid)||pid<1)throw Error('Invalid owner PID; manual review required')
 try{process.kill(pid,0);return true}catch(e){if(e.code==='ESRCH')return false;throw e}
}
// Never replay the interrupted business action. Recovery only accepts the original
// registered cleanup, and only through ensp_cli's existing identity/config guard.
export async function recoverAcceptance({runDir,plan,execute,signal,tools=['ensp_cli'],validate}){
 runDir=resolve(runDir)
 validateAcceptancePlan(plan,tools)
 const original=JSON.parse(await readFile(join(runDir,'summary.json'),'utf8'))
 if(original.status==='UNCONFIRMED'||original.stop_confirmed===false)throw Error('Original action stop is unconfirmed; conflicting recovery refused')
 if(original.plan_sha256!==acceptancePlanHash(plan))throw Error('Original plan hash mismatch; recovery refused')
 if(['RUNNING','CLEANING_UP'].includes(original.status)&&alive(original.pid))throw Error('Acceptance owner is still active; recovery refused')
 if(!Array.isArray(original.armed))throw Error('No persisted cleanup ledger; manual review required')
 const actions = new Map()
 let lastIndex = -1
 for (const entry of original.armed) {
   const index = plan.steps.findIndex(step => step.name === entry?.name)
   if (index <= lastIndex || !plan.steps[index].cleanup || entry.label !== entry.name + '-1') {
     throw Error('Invalid cleanup ledger; manual review required')
   }
   actions.set('cleanup-' + entry.label, plan.steps[index].cleanup)
   lastIndex = index
 }
 const lockPath=join(runDir,'cleanup-recovery.lock'),lock=await open(lockPath,'wx',0o600)
 const redact=createRedactor(credentialValues(plan))
 const atomic=async value=>{
  const temporary=join(runDir,`${randomUUID()}.tmp`)
  const file=await open(temporary,'wx',0o600)
   // Only typed ledger metadata is stored here. Tool output is sanitized separately.
   try{await file.writeFile(JSON.stringify(value,null,2));await file.sync()}finally{await file.close()}
  await rename(temporary,join(runDir,'cleanup-recovery.json'))
 }
 try{
  await lock.writeFile(JSON.stringify({pid:process.pid,started:new Date().toISOString()}));await lock.sync()
  let previous
  try{previous=JSON.parse(await readFile(join(runDir,'cleanup-recovery.json'),'utf8'))}catch(e){if(e.code!=='ENOENT')throw e}
  if(previous?.stop_confirmed===false || previous?.status === 'RECOVERY_UNCONFIRMED')throw Error('Previous recovery stop is unconfirmed; recovery refused')
  if (previous && (!Array.isArray(previous.cleanup) || previous.status === 'RECOVERING' ||
      (previous.plan_sha256 !== undefined && previous.plan_sha256 !== original.plan_sha256))) {
    throw Error('Incomplete or inconsistent recovery ledger; manual review required')
  }
  for (const row of [...(original.cleanup ?? []), ...(previous?.cleanup ?? [])]) {
    if (!actions.has(row?.name) || !['PASS','ERROR','RUNNING','SKIPPED_UNCONFIRMED'].includes(row.status)) throw Error('Invalid recovery ledger; manual review required')
    if (row.status === 'RUNNING' || row.status === 'SKIPPED_UNCONFIRMED') throw Error('Cleanup stop is unconfirmed; manual review required')
  }
  const completed=new Set([...(original.cleanup??[]),...(previous?.cleanup??[])].filter(r=>r.status==='PASS').map(r=>r.name))
  const context={run_dir:runDir,steps:{}}
  for(const row of original.steps??[]){
   const step=plan.steps.find(s=>{
    const suffix=row.name?.startsWith(`${s.name}-`)?row.name.slice(s.name.length+1):''
    return /^[1-9]\d*$/u.test(suffix)&&Number(suffix)<=(s.repeat??1)
   })
   if(!step)continue
   // A later repeat supersedes the earlier result even when it was interrupted
   // before writing its evidence. Never recover using an earlier round's journal.
   delete context.steps[step.name]
   if(!row.evidence)continue
   if(basename(row.evidence)!==row.evidence || row.evidence !== row.name + '.json')throw Error('Invalid step evidence path')
   try{
    const evidencePath=await realpath(join(runDir,row.evidence)),rel=relative(await realpath(runDir),evidencePath)
    if(isAbsolute(rel)||rel==='..'||rel.startsWith('../')||rel.startsWith('..\\'))throw Error('Step evidence escapes run directory')
    context.steps[step.name]=JSON.parse(await readFile(evidencePath,'utf8'))
   }catch(e){if(e.code!=='ENOENT')throw e}
  }
  const pending=[]
  // Prepare all recoveries before the first external action. Missing result
  // references (e.g. killed before journal evidence was returned) fail closed.
  for(const [name, action] of [...actions].reverse()){
   if(completed.has(name))continue
   const args=expandAcceptanceReferences(action.args,context)
   if(action.tool!=='ensp_cli'||typeof args.recover_from!=='string'||!args.recover_from.trim()
    ||['commands','commands_file','devices','port','device','recovery_commands','list_changes'].some(k=>args[k]!==undefined)
    ||[args.save,args.dry_run].some(v=>v!==undefined&&v!==false)||JSON.stringify(args).includes('[REDACTED]'))throw Error('Interrupted cleanup requires guarded ensp_cli recover_from without target/command overrides, dry_run or save:true')
   await validate?.(action.tool, args, {runDir,cleanup:true})
   pending.push({name,tool:action.tool,args})
  }
  const state={version:1,plan_sha256:original.plan_sha256,pid:process.pid,started:new Date().toISOString(),original_status:original.status,status:'RECOVERING',ok:false,cleanup:previous?.cleanup??[]}
  const control=createExecutionControl({signal,timeoutMs:plan.cleanup_deadline_ms??30000})
  try{
  await atomic(state)
  for(const action of pending){
   const row={name:action.name,status:'RUNNING',started:new Date().toISOString(),evidence:`recovery-${randomUUID()}.json`}
   state.cleanup.push(row);await atomic(state)
   let result
   try{control.check();result=await execute(action.tool,action.args,{runDir,cleanup:true,signal:control.signal,deadline:control.deadline});row.status=operationOk(result,action.tool)?'PASS':'ERROR'}
   catch(e){result={ok:false,error:redact(e.message),...(e.execution?{execution:e.execution}:{})};row.status='ERROR';if(control.signal.aborted&&e.execution?.stop_confirmed!==true)state.stop_confirmed=false}
   if(stopUnconfirmed(result))state.stop_confirmed=false
   if(state.stop_confirmed===false)row.status='ERROR'
   row.finished=new Date().toISOString();await atomic(state)
   await writeFile(join(runDir,row.evidence),JSON.stringify(redactResult(result,redact),null,2),{flag:'wx',mode:0o600})
   // A blocked guard can invalidate earlier LIFO states. Stop, do not continue.
   if(row.status!=='PASS')break
  }
  const successful=new Set(state.cleanup.filter(r=>r.status==='PASS').map(r=>r.name))
  state.ok=state.stop_confirmed!==false && pending.every(a=>successful.has(a.name))
  state.status=state.stop_confirmed===false?'RECOVERY_UNCONFIRMED':state.ok?'RECOVERED':'RECOVERY_BLOCKED';state.finished=new Date().toISOString()
  await atomic(state)
  return state
  }finally{control.dispose()}
 }finally{await lock.close();await unlink(lockPath)}
}
