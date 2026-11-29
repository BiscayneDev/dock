import { redirect } from "next/navigation"

export default function LegacyRedirectPage() {
  redirect("/knowledge?type=domain")
}
