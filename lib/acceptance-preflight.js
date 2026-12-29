import {prepareCliEntries} from './cli-plan.js'
import { prepareReferenceRequest } from './vrp-command-lookup.js'

import { validateRegisteredArguments } from './tool-arguments.js'
export { validateToolArguments } from './tool-arguments.js'

export function validateAcceptanceArguments(tool, args, path = 'args', references = false) {
  validateRegisteredArguments(tool.name, args, tool.inputSchema, path, { references })
  if (references && JSON.stringify(args).includes('${')) return
  if (tool.name === 'ensp_cli' && args.recover_from === undefined && args.list_changes === undefined
      && !args.topology_path && args.commands_file === undefined && !args.devices?.some(entry => entry.commands_file !== undefined)) {
    prepareCliEntries(args)
  }
  if (tool.name === 'ensp_ref') prepareReferenceRequest(args)
}
export function preflightAcceptance(plan,tools){
  const known=new Set()
  for(const step of plan.steps??[]){
    for(const action of [step,step.cleanup].filter(Boolean)){
      const tool=tools.find(t=>t.name===action.tool)
      if(!tool)throw Error(`Unknown tool: ${action.tool}`)
      validateAcceptanceArguments(tool, action.args, step.name, true)
      const text=JSON.stringify(action.args)
      for(const match of text.matchAll(/\$\{([^}]+)\}/gu)){
        const ref=match[1].split('.')
        if(match[1]!=='run_dir'&&!(ref[0]==='steps'&&ref.length>=3&&(known.has(ref[1])||(action===step.cleanup&&ref[1]===step.name))))throw Error(`Invalid/forward reference: ${match[1]}`)
      }
    }
    known.add(step.name)
  }
}
