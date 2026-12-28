function credits(value) {
  const amount = Number(value)
  return Number.isFinite(amount) && amount > 0 ? amount : 0
}

// Net funding = spendable + held + captured usage from the same wallet snapshot.
// Purchases, gifts and positive adjustments increase funding. Posted refund debits
// and negative adjustments reduce it. Holds, releases and captures only move credits.
export function computeCreditMeter(wallet) {
  const available = credits(wallet?.availableCredits)
  const reserved = credits(wallet?.reservedCredits)
  const consumed = credits(wallet?.lifetimeConsumedCredits)
  const total = available + reserved + consumed
  const availablePct = total ? available / total * 100 : 0
  const reservedPct = total ? Math.min(100 - availablePct, reserved / total * 100) : 0
  const remainingPct = Math.floor(availablePct * 10) / 10
  const state = wallet?.isRestricted ? 'is-restricted'
    : availablePct <= 15 ? 'is-low' : availablePct <= 35 ? 'is-mid' : 'is-healthy'
  const summary = wallet?.isRestricted ? 'Wallet restricted' : total ? `${remainingPct}% available` : 'No funded credits'
  const label = `${summary}. ${available} of ${total} credits available, ${reserved} reserved, ${consumed} consumed.`
  return { available, reserved, consumed, total, availablePct, reservedPct, remainingPct, state, summary, label }
}
