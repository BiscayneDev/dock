import assert from "node:assert/strict"
import test from "node:test"
import {
  fallbackArchitectPitch,
  parseArchitectResponse,
} from "../lib/venture-architect-pure.ts"

const CRYPTO_LAW_PITCH = `AI Native Law firm:
Crypto companies need legal opinions before they launch with payment or banking providers. These legal opinions are time consuming and expensive, anywhere from $10k-50k.

They all end up using the same 10+ service providers to bring their actual product/platform/app to market, and don't actually need any licenses for first launch.

They generally need some basic country guidance - and a basic legal opinion stating that they are cleared to operate.

I want to spin up a firm that manages creating these initial legal opinions for startups - and then connects them to larger more specialized legal talent.`

test("fallbackArchitectPitch turns a multi-paragraph pitch into a structured venture with 4 missions", () => {
  const res = fallbackArchitectPitch(CRYPTO_LAW_PITCH)
  assert.equal(res.name, "AI Native Law firm")
  assert.ok(res.oneLiner.length <= 240)
  assert.equal(res.missions.length, 4)
  assert.match(res.chiefOpeningMessage, /1\./)
  assert.match(res.chiefOpeningMessage, /3\./)
})

test("parseArchitectResponse parses fenced JSON and preserves domain-specific missions", () => {
  const llmOutput = `Here is the plan:
\`\`\`json
{
  "name": "ClearOpinion",
  "nameOptions": ["ClearOpinion", "RailCounsel", "LaunchLex"],
  "oneLiner": "Fast fixed-fee legal opinions and jurisdiction guidance for crypto startups onboarding with payment and banking providers.",
  "icp": "Pre-launch crypto startups integrating fiat on-ramps, payment processors, or banking partners",
  "painPoint": "Standard legal opinions cost $10k-$50k and take weeks even though startups use the same 10+ service providers",
  "wedgeOffer": "48-hour fixed-fee 'Cleared to Operate' legal opinion + country guidance package for top 10 crypto payment/banking providers",
  "pricing": "$2,500 flat fee + 15% referral fee to specialized partner law firms",
  "advantage": "Standardized AI-drafted provider templates reviewed by boutique partner counsel at 5x lower cost and 10x speed",
  "biggestRisk": "Unauthorized practice of law (UPL) — payment providers require a licensed attorney's signature on the opinion letter",
  "chiefOpeningMessage": "Smart wedge — $10k-$50k for boilerplate payment-provider opinions is a classic arbitrage. The make-or-break question is attorney sign-off: payment rails won't accept an unsigned AI memo.\\n\\n1. Do you already have 1-2 crypto attorneys willing to review and sign standardized opinions for a flat fee?\\n2. Which 3 payment or banking providers do your target founders hit first?\\n3. What's your target price point for the first 5 paying startups?",
  "missions": [
    {
      "stageId": "idea",
      "title": "Map the top 10 crypto payment & banking provider opinion checklists",
      "description": "Audit exact compliance and legal-opinion requirements for MoonPay, Bridge, Stripe Crypto, Mercury, and 6 more.",
      "swarmGoal": "Map the exact legal-opinion and jurisdiction-guidance checklists required by the top 10 crypto payment and banking providers."
    },
    {
      "stageId": "build",
      "title": "Build the opinion intake web app & landing page",
      "description": "Create an interactive intake questionnaire + fixed-fee landing page preview.",
      "swarmGoal": "Build a conversion-ready landing page and legal-opinion intake flow mockup (render_html_preview) for ClearOpinion."
    },
    {
      "stageId": "identity",
      "title": "Source 20 boutique crypto law partners for sign-off & referrals",
      "description": "Build a shortlist of boutique crypto attorneys for flat-fee review + specialized referral handoffs.",
      "swarmGoal": "Identify 20 boutique crypto law firms and draft a partner sign-off and specialized referral agreement outline."
    }
  ]
}
\`\`\``

  const res = parseArchitectResponse(llmOutput, CRYPTO_LAW_PITCH)
  assert.equal(res.name, "ClearOpinion")
  assert.deepEqual(res.nameOptions, ["ClearOpinion", "RailCounsel", "LaunchLex"])
  assert.equal(res.missions.length, 3)
  assert.equal(res.missions[0].id, "mission-1")
  assert.match(res.biggestRisk, /Unauthorized practice of law/i)
  assert.match(res.chiefOpeningMessage, /attorney sign-off/i)
})
