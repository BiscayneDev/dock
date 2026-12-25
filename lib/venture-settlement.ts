import type { SupabaseClient } from '@supabase/supabase-js'
import type { HydratedVenturePlaybook } from './venture-playbook'

// Only active ventures need a lookup. Never infer unique customers or net revenue
// from this ledger: test purchases, refunds and repeat buyers can all exist.
export async function withSettlement(
  db: SupabaseClient, workspaceId: string, book: HydratedVenturePlaybook, owner: boolean,
): Promise<HydratedVenturePlaybook> {
  if (!owner) return book
  let note = 'Commerce settlement status unavailable. Check the ledger before drawing conclusions.'
  try {
    const {data, error} = await db.from('workspace_revenue_events')
      .select('project_id')
      .eq('workspace_id', workspaceId)
      .eq('project_id', book.projectId)
      .eq('source', 'moonpay_commerce')
      .eq('asset', 'USDC')
      .gt('amount_micro_usdc', 0)
      .limit(1).maybeSingle()
    if (!error && data === null) {
      note = 'No USDC settlement recorded for this venture in MoonPay Commerce. Ask a prospect to try the paid offer.'
    } else if (!error && data?.project_id === book.projectId) {
      note = 'USDC settlement recorded for this venture in MoonPay Commerce. Confirm who paid and what they bought.'
    }
  } catch {
    // An unavailable ledger must not block the playbook or look like no sales.
  }
  return {
    ...book,
    stages: book.stages.map(stage => stage.id === 'sell'
      ? {...stage, description: `${stage.description} ${note}`}
      : stage),
  }
}
