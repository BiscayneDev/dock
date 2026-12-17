import test from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {buildProtocolPrompt} from '../lib/briefs.ts'

const source = path => readFileSync(new URL('../'+path,import.meta.url),'utf8')

test('Chief chat carries the same intent and approval rules even without a project', async () => {
  const route = source('app/api/chat/stream/route.ts')
  assert.match(route,/agent === chiefAgent \? await chiefSystemPrompt\(projectId, prompt\)/)
  assert.match(route,/systemParts = \[\s*base,[\s\S]*systemParts.join[\s\S]*inferenceStream\(\{[\s\S]*system: system/)
  const server = source('lib/onboarding-server.ts')
  assert.match(server,/\[CHIEF_COMPANION, core, memory\]/)
  const {CHIEF_COMPANION: prompt} = await import('../lib/chief-companion.ts')
  for (const clause of ['brainstorm','explicit delegation','approval','pricing','smallest']) assert.ok(prompt.includes(clause),clause)
  assert.ok(prompt.length < 850)
})

test('project chat can explore without issuing a proposal, but work still requires approval',()=>{
  const protocol = buildProtocolPrompt([{key:'build',displayName:'Builder'}])
  assert.match(protocol,/brainstorming.*no task block/)
  assert.match(protocol,/The owner approves it before any subagent runs/)
  assert.match(protocol,/"assignments" has one entry per subagent/)
  assert.match(source('lib/specialist-craft.ts'),/consequential decisions only/)
})
