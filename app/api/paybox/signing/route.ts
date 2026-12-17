export function GET() {
  return Response.json({ error: "Shared wallet settings retired. Use workspace settings." }, { status: 410 })
}

export const POST = GET
