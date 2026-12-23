export type ProjectChoice={name:string;id?:string;source?:string;detail?:string;updated?:string}
export function composeHomeBrief(project:ProjectChoice|undefined,task:string){
  const label=project?.name.trim()
  const goal=(label?label+" — ":"")+task.trim()
  if(!task.trim()||goal.length>280)return null
  const id=project?.id?.startsWith("dock:")?project.id.slice(5):null
  return {action:"compose",goal,projectId:id,budgetCents:40}
}

export type CrewProgress = { steps:string[]; decision?:string }
export function crewUpdate(state:string, progress?:CrewProgress) {
  if(progress?.decision)return "Your draft is ready. Review it before anything goes to GitHub."
  if(state==="failed")return "Work stopped. Check the details before trying again."
  if(state==="succeeded")return "The crew finished. You can read their report below."
  if(state==="approved")return "Your request is in the queue."
  const last=progress?.steps.at(-1)
  if(last==="github_list_files")return "The crew is finding where to make the change."
  if(last==="github_read_file")return "The crew is checking how the app works today."
  if(last==="propose_github_pr")return "The crew is preparing a draft for your review."
  return "The crew is working on your request."
}
