import { redirect } from "next/navigation"

export default function LegacyRedirectPage() {
  redirect("/work?tab=projects")
}
