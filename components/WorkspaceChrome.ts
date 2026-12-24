// Static controls shared by Next and the offline Mac bundle. No browser or data dependencies.
import { createElement as h, Fragment } from "react"
import { MessageSquarePlus, Search, House, Inbox, Layers, Settings, FolderOpen, FilePenLine, History, PanelRight, ArrowUpRight, Laptop } from "lucide-react"

export const chrome = {
  chief: ["Ask Chief", MessageSquarePlus],
  commands: ["Commands", Search],
  home: ["Home", House],
  inbox: ["Inbox", Inbox],
  work: ["Work", Layers],
  settings: ["Settings", Settings],
  project: ["Project", FolderOpen],
  answers: ["Use an answer", FilePenLine],
  local: ["On this Mac", Laptop],
} as const

export const workspaceRoutes = {
  home: "/home", inbox: "/inbox", work: "/work", chief: "/assistant",
} as const

export function ChromeLabel({name, labelClass}: {name:keyof typeof chrome; labelClass?:string}) {
  const [text, Icon] = chrome[name]
  return h(Fragment, null, h(Icon, {"aria-hidden":true, size:name==="project"||name==="answers"?15:17}),
    h("span",{className:labelClass},text))
}

export const chromeIcons = {history:History, panel:PanelRight, open:ArrowUpRight, folder:FolderOpen}
export function ChromeIcon({name}:{name:keyof typeof chromeIcons}) {
  return h(chromeIcons[name], {"aria-hidden":true,size:name==="history"?18:name==="panel"?17:15})
}
