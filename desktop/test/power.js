const pause = ms=>new Promise(r=>setTimeout(r,ms))
await pause(300)
await window.openPower({})
const q=s=>document.querySelector("#power "+s)
if(!q("#powerModel")||!q("[data-power=tool-claude]")||!q("[data-power=tool-codex]"))throw Error(document.querySelector("#power").innerText)
q("[data-power=test]").click()
for(let i=0;i<360&&!q("details");i++)await pause(500)
if(!q("details"))throw Error(document.querySelector("#power").innerText)
q("details").open=true
return document.querySelector("#power").innerText
