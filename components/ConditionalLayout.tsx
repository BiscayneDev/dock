"use client"
import { usePathname } from "next/navigation"
import { Sidebar } from "@/components/Sidebar"
import { MobileTopStatusStrip } from "@/components/ShellPnlPill"
import { ToastProvider } from "@/components/ToastProvider"
import { CommandPalette } from "@/components/CommandPalette"

export function ConditionalLayout({ children }: { children: React.ReactNode }) {
  const pathname = usePathname()
  const isSetup = pathname.startsWith("/setup")
  const isLanding = pathname === "/"
  const isOnboarding = pathname === "/onboarding"
  const isPublicReceipt = pathname.startsWith("/s/")
  const isDinghyConnect = pathname.startsWith("/connect/dinghy")
  const isMcpReportConnect = pathname === "/connect/mcp-report"

  if (isSetup || isLanding || isOnboarding || isPublicReceipt || isDinghyConnect || isMcpReportConnect || pathname === "/login") {
    return <>{children}</>
  }

  return (
    <>
      <div className="dock-workspace flex min-h-[100dvh]">
        <Sidebar />
        <div className="flex min-w-0 flex-1 flex-col">
          <MobileTopStatusStrip />
          <main className={pathname === "/home" || pathname === "/assistant" ? "min-w-0 flex-1" : "min-w-0 flex-1 overflow-y-auto p-4 pb-[calc(4.75rem+env(safe-area-inset-bottom))] md:p-6 md:pb-6"}>
            {children}
          </main>
        </div>
      </div>
      <CommandPalette />
      <ToastProvider />
    </>
  )
}
