export type ProjectChoice={name:string;id?:string;source?:string;detail?:string;updated?:string}
export function composeHomeBrief(project:ProjectChoice|undefined,task:string){
  const label=project?.name.trim()
  const goal=(label?label+" — ":"")+task.trim()
  if(!task.trim()||goal.length>280)return null
  const id=project?.id?.startsWith("dock:")?project.id.slice(5):null
  return {action:"compose",goal,projectId:id,budgetCents:40}
}
