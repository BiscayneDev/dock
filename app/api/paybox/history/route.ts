export function GET() {
  return Response.json({ error: "Shared payment history retired." }, { status: 410 })
}
