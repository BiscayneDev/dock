// This is the public static distribution surface only; no arbitrary paths or auth bypass.
const macArchive = /^\/updates\/macos\/Dock-[1-9][0-9]{0,3}\.(?:0|[1-9][0-9]{0,3})\.(?:0|[1-9][0-9]{0,3})\.zip(?![\s\S])/

export function isDockMacUpdateAsset(pathname: string): boolean {
  return pathname === "/updates/macos/appcast.xml" || macArchive.test(pathname)
}
