import {sceneApp,serveApp} from "@5d-tech/scene-loop"
// dockSnapshot is a JSON literal prefixed by the packager, never evaluated in Dock.
export const app=sceneApp({
  title:dockSnapshot.title, html:dockSnapshot.html,
  state:{app:{load:()=>({})},session:()=>({revision:0})},
  views:{snapshot:{of:({session})=>({revision:session?.revision??0})}},
  events:()=>({}),
  prompt(){return "Open the interactive scene to try this private snapshot."},
  turns:{model:"default",system:"Answer only about this snapshot.",tools:[]}
})
if(import.meta.main){
  const agent=await serveApp(app)
  Bun.serve({hostname:process.env.HOST,port:Number(process.env.PORT??8080),fetch:agent.fetch,idleTimeout:255})
}
