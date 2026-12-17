export function POST() {
  return Response.json({ error: "Direct payments retired. Use workspace budgets." }, { status: 410 })
}
