export function allocateByWeights(totalCents: number, weights: number[]): number[] {
  if (!Number.isInteger(totalCents) || totalCents < 0) throw new Error("Amount must be a non-negative number of cents");
  if (!Array.isArray(weights) || weights.length === 0) throw new Error("At least one participant is required");
  if (weights.some((weight) => !Number.isFinite(weight) || weight < 0)) throw new Error("Weights must be non-negative numbers");
  const totalWeight = weights.reduce((sum, value) => sum + value, 0);
  if (totalWeight <= 0) throw new Error("At least one weight must be positive");

  const raw = weights.map((weight) => (totalCents * weight) / totalWeight);
  const result = raw.map(Math.floor);
  let remainder = totalCents - result.reduce((sum, value) => sum + value, 0);
  const order = raw
    .map((value, index) => ({ index, fraction: value - Math.floor(value) }))
    .sort((a, b) => b.fraction - a.fraction || a.index - b.index);

  for (let index = 0; index < remainder; index += 1) {
    const target = order[index]!.index;
    result[target] = result[target]! + 1;
  }
  return result;
}

export function allocateItemQuantities(totalCents: number, itemQuantity: number, claims: Array<{ key: string; quantity: number }>) {
  if (!Number.isInteger(itemQuantity) || itemQuantity < 1 || itemQuantity > 20) throw new Error("Item quantity must be between 1 and 20");
  const ordered = [...claims].sort((first, second) => first.key.localeCompare(second.key));
  if (new Set(ordered.map((claim) => claim.key)).size !== ordered.length) throw new Error("Claim keys must be unique");
  if (ordered.some((claim) => !Number.isInteger(claim.quantity) || claim.quantity < 1 || claim.quantity > itemQuantity)) throw new Error("Claim quantity is invalid");
  const claimedQuantity = ordered.reduce((sum, claim) => sum + claim.quantity, 0);
  if (claimedQuantity > itemQuantity) throw new Error("Claimed quantity exceeds item quantity");
  const unitAmounts = allocateByWeights(totalCents, Array.from({ length: itemQuantity }, () => 1));
  const claimedCents = unitAmounts.slice(0, claimedQuantity).reduce((sum, amount) => sum + amount, 0);
  const amounts = claimedQuantity ? allocateByWeights(claimedCents, ordered.map((claim) => claim.quantity)) : [];
  return {
    claimedQuantity,
    claimedCents,
    shares: ordered.map((claim, index) => ({ key: claim.key, quantity: claim.quantity, amountCents: amounts[index]! })),
  };
}

// Accepts either "33.33" or the Swedish "33,33" -- the frontend's split/amount fields are plain
// text inputs (not type="number", which silently rejects a comma decimal separator entirely), so
// this is the actual system boundary where a user-typed value first becomes a number.
function parseDecimal(value: unknown): number {
  return Number(String(value).trim().replace(",", "."));
}

export function calculateShares(totalCents: number, mode: string, entries: Array<{ value: unknown }>): number[] {
  if (!Array.isArray(entries) || entries.length === 0) throw new Error("Choose at least one participant");
  if (mode === "equal") return allocateByWeights(totalCents, entries.map(() => 1));
  if (mode === "shares") return allocateByWeights(totalCents, entries.map((entry) => parseDecimal(entry.value)));
  if (mode === "percentage") {
    const percentages = entries.map((entry) => parseDecimal(entry.value));
    const total = percentages.reduce((sum, value) => sum + value, 0);
    if (Math.abs(total - 100) > 0.001) throw new Error("Percentages must add up to 100");
    return allocateByWeights(totalCents, percentages);
  }
  if (mode === "exact") {
    const shares = entries.map((entry) => Math.round(parseDecimal(entry.value) * 100));
    if (shares.some((share) => !Number.isInteger(share) || share < 0)) throw new Error("Exact amounts must be valid and non-negative");
    if (shares.reduce((sum, value) => sum + value, 0) !== totalCents) throw new Error("Exact amounts must equal the expense total");
    return shares;
  }
  throw new Error("Unknown split mode");
}

type Participant = { id: number };
type Expense = { payerId: number; amountCents: number; shares: Array<{ participantId: number; amountCents: number }> };
type Payment = { fromId: number; toId: number; amountCents: number };

export function simplifyDebts(participants: Participant[], expenses: Expense[], payments: Payment[] = []) {
  const balances = new Map(participants.map((participant) => [participant.id, 0]));
  for (const expense of expenses) {
    balances.set(expense.payerId, (balances.get(expense.payerId) || 0) + expense.amountCents);
    for (const share of expense.shares) {
      balances.set(share.participantId, (balances.get(share.participantId) || 0) - share.amountCents);
    }
  }
  for (const payment of payments) {
    balances.set(payment.fromId, (balances.get(payment.fromId) || 0) + payment.amountCents);
    balances.set(payment.toId, (balances.get(payment.toId) || 0) - payment.amountCents);
  }

  return settleBalances(balances);
}

export function settleBalances(balances: Map<number, number>) {
  const debtors = [];
  const creditors = [];
  for (const [id, balance] of balances) {
    if (balance < 0) debtors.push({ id, amount: -balance });
    if (balance > 0) creditors.push({ id, amount: balance });
  }
  debtors.sort((a, b) => b.amount - a.amount || a.id - b.id);
  creditors.sort((a, b) => b.amount - a.amount || a.id - b.id);

  const settlements = [];
  let debtorIndex = 0;
  let creditorIndex = 0;
  while (debtorIndex < debtors.length && creditorIndex < creditors.length) {
    const debtor = debtors[debtorIndex]!;
    const creditor = creditors[creditorIndex]!;
    const amountCents = Math.min(debtor.amount, creditor.amount);
    if (amountCents > 0) settlements.push({ fromId: debtor.id, toId: creditor.id, amountCents });
    debtor.amount -= amountCents;
    creditor.amount -= amountCents;
    if (debtor.amount === 0) debtorIndex += 1;
    if (creditor.amount === 0) creditorIndex += 1;
  }
  return { balances: Object.fromEntries(balances), settlements };
}
