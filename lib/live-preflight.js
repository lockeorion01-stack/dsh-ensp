import { normalizeOperationResult } from './operation-result.js'

export function preflightFailure(result) {
  const ping = result?.steps?.find(s => s.op === 'ping');
  const errors = (result?.steps ?? []).map(s => s.error ?? '').join('; ');
  if (/another GUI operation is active/.test(errors)) return {code:'GUI_BUSY', message:'Another GUI job owns the input mutex; inspect its status or deadline.'};
  if (ping?.desktop_available === false) return {code:'DESKTOP_UNAVAILABLE', message:'Interactive desktop unavailable; unlock Windows before live verification.'};
  if (!result?.ok || !ping?.pong) return {code:'BRIDGE_FAILURE', message:errors || result?.error || 'GUI bridge preflight failed.'};
  const windows=result.steps.find(s=>s.op==='ensp')?.windows ?? [];
  if (windows.length !== 1) return {code:'WINDOW_SELECTION_REQUIRED',message:`Expected one open eNSP window; found ${windows.length}.`};
  return null;
}

// Keep the live runner testable with an injected, non-GUI executor. Only the
// opt-in binary below the CLI boundary supplies the actual registry.
export async function runLiveVerification({ topology, output, plan, call, signal }) {
  const report = { timestamp: new Date().toISOString(), topology, stages: [], ok: false, plan_passed: null }
  let attempted = false, uncertain = false
  async function stage(name, tool, args, cleanup = false) {
    if (!cleanup) signal?.throwIfAborted()
    let result
    try {
      result = normalizeOperationResult(tool, await call(tool, args, { signal: cleanup ? undefined : signal }))
    } catch (error) {
      result = { ok: false, error: error.message, execution: error.execution ?? { status: 'unconfirmed', stop_confirmed: false } }
    }
    report.stages.push({ name, result })
    if (result.execution?.status === 'unconfirmed' || result.execution?.stop_confirmed === false) {
      uncertain = true
      report.ok = false
      report.errorCode = 'STOP_UNCONFIRMED'
      report.error = 'Operation stop is unconfirmed. Verify the isolated lab manually before another action.'
    }
    return result
  }
  const gui = (name, steps, cleanup) => stage(name, 'ensp_gui', {
    topology_path: topology, allow_cursor_takeover: true, steps,
  }, cleanup)
  try {
    const preflight = await gui('preflight', [{ op: 'ping' }, { op: 'ensp' }])
    const failure = preflightFailure(preflight)
    if (failure) { report.errorCode ??= failure.code; throw Error(failure.message) }
    const start = await gui('start_and_vrp_ready', [{ op: 'start_all' }])
    attempted = start.ok || start.execution?.may_have_applied !== false
    if (!start.ok || uncertain) throw Error('Start/readiness failed; inspect stages')
    const capture = await gui('canvas', [{ op: 'normalize_canvas', ensp: true }, { op: 'shot', ensp: true, out: output + '.topology.png' }])
    if (!capture.ok || uncertain) throw Error('Canvas verification failed')
    if (plan) {
      const acceptance = await stage('acceptance', 'ensp_labtest', { plan_path: plan, report_prefix: output + '.acceptance' })
      report.plan_passed = acceptance.ok === true && !uncertain
      if (!report.plan_passed) throw Error('Acceptance failed')
    }
    signal?.throwIfAborted()
    report.ok = true
  } catch (error) {
    report.error ??= error.message
  } finally {
    if (attempted && !uncertain) {
      const stop = await gui('stop', [{ op: 'stop_all' }], true)
      if (!stop.ok) {
        report.ok = false
        report.error ??= 'Stop verification failed; inspect the isolated lab'
      }
    }
  }
  return report
}
