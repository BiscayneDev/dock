import test from 'node:test'
import assert from 'node:assert/strict'
import { DESIGN_CRAFT, SPECIALIST_CHARTERS } from '../lib/specialist-craft.ts'
import { orchestrateExperiment } from '../lib/tinker/contract.ts'
import { checkedDocument } from '../lib/tinker/validate.ts'

// Contract test only: model responses are synthetic, not a visual quality score.
const concept = '<!doctype html><html><head><title>Current</title></head><body><button data-smoke>Try another color</button><script>document.querySelector("button").onclick=()=>document.body.style.background="blue"</script></body></html>'
const page = concept.replace('Try another color', 'Preview a color').replace('<body>', '<body><h1>Current</h1>')

async function draft(request, source, result) {
  const steps = []
  const brief = 'STATELESS: a local color preview only'
  const output = await orchestrateExperiment(request, source, async step => {
    steps.push(step)
    return step.role === 'chief' ? brief : result
  })
  assert.deepEqual(steps.map(step => step.role), ['chief', 'builder'])
  const [lead, builder] = steps
  assert.deepEqual(JSON.parse(lead.prompt), { request, revision: Boolean(source) })
  assert.deepEqual(JSON.parse(builder.prompt), { request, brief, ...(source ? {source} : {}) })
  assert.ok(builder.system.includes(DESIGN_CRAFT))
  assert.ok(SPECIALIST_CHARTERS.designer.includes(DESIGN_CRAFT))
  assert.doesNotMatch(builder.system, /Grade product|propose_github_pr|github_list_files/)
  assert.match(builder.system, /Use no network/)
  assert.equal(checkedDocument(output.draft, source, output.durable), result)
  return {lead, builder, output}
}

test('an open idea gets the existing design standard without extra agents or tools', async () => {
  const {lead, builder} = await draft('Spin up an idea for folding lanterns', undefined, concept)
  assert.match(lead.system, /one plausible direction/)
  assert.match(builder.system, /inline SVG illustration or working demonstration/)
  assert.doesNotMatch(builder.system, /lanterns/i)
})

test('a concept-to-page edit keeps the exact design source as data only for Builder', async () => {
  const {lead, builder} = await draft('Turn that into a landing page', concept, page)
  assert.ok(!JSON.stringify(lead).includes(concept))
  assert.ok(!builder.system.includes(concept))
  assert.match(builder.system, /carry forward the name, visual identity/)
  assert.match(builder.system, /Never invent testimonials/)
  assert.match(builder.system, /main action work locally/)
})
