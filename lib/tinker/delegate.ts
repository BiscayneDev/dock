type Member = {key:string;displayName:string;isChief:boolean}

export function codingAgent(roster:Member[], speaker:Member) {
  if (!speaker.isChief) return speaker
  const peers = roster.filter(a => !a.isChief)
  return peers.find(a => a.key === "builder")
    ?? peers.find(a => /^(builder|engineer|software engineer)$/i.test(a.key) ||
                       /^(builder|engineer|software engineer)$/i.test(a.displayName))
}
