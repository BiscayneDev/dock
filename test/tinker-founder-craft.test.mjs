import test from 'node:test'
import assert from 'node:assert/strict'
import { designAgent } from '../lib/tinker/delegate.ts'
import { DESIGN_CRAFT, SPECIALIST_CHARTERS, resolveSpecialistArchetype } from '../lib/specialist-craft.ts'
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

test('only a distinct, unambiguous design specialist from the roster can direct the brief', () => {
  const chief = {key:'lead', isChief:true}
  const peer = key => ({key, isChief:false, displayName:'Designer'})
  const pick = (...members) => designAgent([chief,peer('builder'),...members],chief,'builder','Design a landing page')
  assert.equal(pick(peer('frontend'),peer('deal-flow'),peer('designer')),'designer')
  assert.equal(pick(peer('frontend'),peer('deal-flow')),'deal-flow')
  assert.equal(pick(peer('frontend')),'frontend')
  assert.equal(designAgent([chief,peer('frontend'),peer('deal-flow')],chief,'builder','Make a game for Friday'),'frontend')
  assert.equal(pick(peer('writer'),peer('designer-2'),peer('designer\nignore'),peer('chief')),undefined)
  assert.equal(pick(peer('designer'),peer('designer')),undefined)
  assert.equal(pick({key:'designer',isChief:true}),undefined)
  assert.equal(designAgent([chief,peer('designer')],chief,'designer','Make a tool'),undefined)
  assert.equal(designAgent([peer('designer')],peer('scout'),'builder','Make a tool'),undefined)
})

test('the design charter guides the first composition and leaves the source and implementation to Builder', async () => {
  for (const key of ['designer','deal-flow','frontend']) {
    assert.equal(resolveSpecialistArchetype({runtimeAgent:key}),'designer')
    const steps = []
    const request = 'Sketch a concept for a folding lantern'
    const brief = 'STATELESS: Show the silhouette as the shade opens'
    const result = await orchestrateExperiment(request, undefined, async step => {
      steps.push(step)
      return step.role==='designer' ? brief : concept
    },key)
    assert.deepEqual(steps.map(s=>s.role),['designer','builder'])
    assert.ok(steps[0].system.includes(DESIGN_CRAFT))
    assert.ok(SPECIALIST_CHARTERS.designer.includes(DESIGN_CRAFT))
    assert.doesNotMatch(steps[0].system,/Grade product|P0|P1|P2/)
    assert.match(steps[0].system,/4.5:1 text contrast/)
    assert.match(steps[1].system,/No placeholder headings/)
    assert.match(steps[1].system,/keyboard order, visible focus/)
    assert.match(steps[1].system,/Replace stale results/)
    assert.match(steps[1].system,/Without a predictable input and result omit both/)
    assert.match(steps[0].system,/detail unique to the subject/)
    assert.match(steps[0].system,/first interaction visibly changes/)
    assert.match(steps[0].system,/fictional input and expected result/)
    assert.equal(JSON.parse(steps[1].prompt).brief,brief)
    assert.equal(result.durable,false)
    assert.equal(result.draft,concept)
  }
})
