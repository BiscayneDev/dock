import {build} from "esbuild"
await build({
  entryPoints:["scripts/agency/scene.mjs"],bundle:true,platform:"node",target:"esnext",format:"esm",
  outfile:"lib/tinker/scene.txt",
  banner:{js:"import {createRequire} from 'node:module';const require=createRequire(import.meta.url);"}
})
