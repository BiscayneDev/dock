import type { Metadata, Viewport } from "next"
import "./globals.css"
import { ConditionalLayout } from "@/components/ConditionalLayout"

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  viewportFit: "cover",
  themeColor: "#0a0a0b",
}

export const metadata: Metadata = {
  title: "Dock",
  description: "The open-source operating system for your company",
  metadataBase: new URL("https://dock-harness.vercel.app"),
  manifest: "/manifest.webmanifest",
  appleWebApp: {
    capable: true,
    statusBarStyle: "black-translucent",
    title: "Dock",
  },
  icons: {
    icon: "/icon-192.svg",
    apple: "/icon-192.svg",
  },
  alternates: {
    types: {
      "text/markdown": "/agents.md",
    },
  },
  keywords: [
    "ai agents",
    "agent os",
    "autonomous agents",
    "task management",
    "agent orchestration",
    "solo founder",
    "ai dashboard",
  ],
  openGraph: {
    title: "Dock",
    description: "The open-source operating system for your company",
    url: "/os",
    siteName: "Dock",
    type: "website",
    locale: "en_US",
  },
  twitter: {
    card: "summary_large_image",
    title: "Dock",
    description: "The open-source operating system for your company",
  },
  other: {
    "theme-color": "#0a0a0f",
  },
}

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body
        className="antialiased"
        style={{ backgroundColor: "#08080b", color: "#e9eaf0" }}
      >
        <ConditionalLayout>{children}</ConditionalLayout>
      </body>
    </html>
  )
}
