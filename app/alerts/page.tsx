import { redirect } from "next/navigation"

export default function LegacyRedirectPage() {
  redirect("/inbox?filter=needs-you")
}
