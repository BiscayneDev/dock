import {workspaceTool} from './mcp-client.js'

export const usage='dock tinker build --prompt "..." --budget <cents> [--parent <runId>] | dock tinker get <runId>'
export async function tinkerCommand(args,call=workspaceTool){
  const [action,...rest]=args
  if(action==='get'&&rest.length===1){
    const {run}=await call('dock_get_run',{runId:rest[0]})
    if(!run?.tinker)throw Error('Not a Tinker run')
    return run
  }
  if(action!=='build'||rest.length%2)throw Error(usage)
  const values=new Map()
  for(let i=0;i<rest.length;i+=2){
    if(!['--prompt','--budget','--parent'].includes(rest[i])||values.has(rest[i]))throw Error(usage)
    values.set(rest[i],rest[i+1])
  }
  const prompt=values.get('--prompt'), budgetCents=Number(values.get('--budget'))
  if(!prompt?.trim()||!Number.isSafeInteger(budgetCents)||budgetCents<1||budgetCents>2000)throw Error(usage)
  return call('dock_tinker_build',{prompt,budgetCents,...(values.has('--parent')?{parentRunId:values.get('--parent')}:{})})
}
