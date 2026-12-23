import {build} from "esbuild"
await build({
  entryPoints:["scripts/agency/scene.mjs"],bundle:true,platform:"node",target:"esnext",format:"esm",
  outfile:"lib/tinker/scene.txt",
  banner:{js:"import {createRequire} from 'node:module';const require=createRequire(import.meta.url);"}
})
// Only the standalone CLI is required to pack. Leave the local VM out of serverless functions.
const {copyFile}=await import("node:fs/promises")
await copyFile("scripts/agency/node_modules/@5d-tech/aex-cli/dist/aex.mjs","lib/tinker/aex.txt")
