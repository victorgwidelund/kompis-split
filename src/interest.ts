import { settleBalances } from "./split.js";

// Optional per-group "savings account" interest. Like every other balance in the app it is derived
// from the ledger on read, never stored. The ledger is replayed night by night:
//   * a debt is interest-free for the first graceDays after the expense was registered (or after its
//     expense date, or after interest was switched on, whichever is latest), so nothing is retroactive;
//   * payments cover the oldest debt first;
//   * what the debtors are charged each night is credited to the creditors in proportion to what they
//     are owed, so the balances always add up to zero.
export const interestGraceDays = 30;

// All dates are YYYY-MM-DD calendar dates in Stockholm, which compare correctly as strings.
export interface InterestPeriod { startedOn: string; endedOn: string | null }
export interface SavingsRate { validFrom: string; ratePercent: number }
export interface DatedExpense { registeredOn: string; expenseDate: string | null; payerId: number; amountCents: number; shares: Array<{ participantId: number; amountCents: number }> }
export interface DatedPayment { paidOn: string; fromId: number; toId: number; amountCents: number }
export interface InterestInput {
  participants: Array<{ id: number }>;
  expenses: DatedExpense[];
  payments: DatedPayment[];
  periods: InterestPeriod[];
  rates: SavingsRate[];
  today: string;
}

const stockholmDate = new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/Stockholm", year: "numeric", month: "2-digit", day: "2-digit" });
export function toStockholmDate(value: Date | string): string {
  return stockholmDate.format(new Date(value));
}

export function addDays(date: string, days: number): string {
  return new Date(Date.parse(`${date}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
}

const latest = (...dates: string[]) => dates.reduce((a, b) => (a > b ? a : b));

// Rounds to whole öre while keeping the sum at exactly zero (largest remainder, ties by id). Anything
// below one öre is the unavoidable rest after someone paid the rounded amount, i.e. settled.
function roundConserving(balances: Map<number, number>): Map<number, number> {
  const open = [...balances].filter(([, value]) => Math.abs(value) >= 1 - 1e-6);
  const result = new Map([...balances.keys()].map((id) => [id, 0]));
  let missing = 0;
  const parts = open.map(([id, value]) => {
    const near = Math.round(value);
    const base = Math.abs(value - near) < 1e-6 ? near : Math.floor(value);
    missing -= base;
    return { id, base, fraction: Math.max(0, value - base) };
  }).sort((a, b) => b.fraction - a.fraction || a.id - b.id);
  for (let index = 0; parts.length && missing !== 0; index = (index + 1) % parts.length) {
    const step = Math.sign(missing);
    // Take surplus öre from the smallest fractions, hand missing öre to the largest.
    parts[step > 0 ? index : parts.length - 1 - index]!.base += step;
    missing -= step;
  }
  for (const part of parts) result.set(part.id, part.base);
  return result;
}

export function balancesWithInterest(input: InterestInput) {
  const { participants, periods, today } = input;
  const balances = new Map(participants.map((person) => [person.id, 0]));
  // Interest in each participant's current debt; reset as soon as they are no longer in debt.
  const owedInterest = new Map(participants.map((person) => [person.id, 0]));
  const add = (map: Map<number, number>, id: number, amount: number) => map.set(id, (map.get(id) || 0) + amount);

  const expensesByDay = new Map<string, DatedExpense[]>();
  const paymentsByDay = new Map<string, DatedPayment[]>();
  const push = <T>(map: Map<string, T[]>, day: string, item: T) => { const key = day > today ? today : day; map.set(key, [...(map.get(key) || []), item]); };
  for (const expense of input.expenses) push(expensesByDay, expense.registeredOn, expense);
  for (const payment of input.payments) push(paymentsByDay, payment.paidOn, payment);

  let fresh: Array<{ graceFrom: string; debts: Array<{ id: number; amount: number }> }> = [];
  const applyDay = (day: string) => {
    for (const expense of expensesByDay.get(day) || []) {
      const effect = new Map<number, number>([[expense.payerId, expense.amountCents]]);
      for (const share of expense.shares) add(effect, share.participantId, -share.amountCents);
      const debts: Array<{ id: number; amount: number }> = [];
      for (const [id, amount] of effect) { add(balances, id, amount); if (amount < 0) debts.push({ id, amount: -amount }); }
      fresh.push({ graceFrom: latest(expense.registeredOn, expense.expenseDate || expense.registeredOn), debts });
    }
    for (const payment of paymentsByDay.get(day) || []) { add(balances, payment.fromId, payment.amountCents); add(balances, payment.toId, -payment.amountCents); }
    for (const [id, interest] of owedInterest) owedInterest.set(id, Math.min(interest, Math.max(0, -(balances.get(id) || 0))));
  };

  const rates = [...input.rates].sort((a, b) => a.validFrom.localeCompare(b.validFrom));
  const nightlyRate = (day: string) => {
    let percent = 0;
    for (const rate of rates) if (rate.validFrom <= day) percent = rate.ratePercent;
    return (1 + percent / 100) ** (1 / 365) - 1;
  };
  const accrueNight = (day: string, period: InterestPeriod) => {
    fresh = fresh.filter((item) => day < addDays(latest(item.graceFrom, period.startedOn), interestGraceDays));
    const freshDebt = new Map<number, number>();
    for (const item of fresh) for (const debt of item.debts) add(freshDebt, debt.id, debt.amount);
    const rate = nightlyRate(day);
    const charges: Array<[number, number]> = [];
    let charged = 0; let credit = 0;
    for (const [id, balance] of balances) {
      if (balance > 0) credit += balance;
      const bearing = -balance - (freshDebt.get(id) || 0);
      if (bearing >= 1) { charges.push([id, bearing * rate]); charged += bearing * rate; }
    }
    if (charged <= 0 || credit <= 0) return;
    for (const [id, balance] of [...balances]) if (balance > 0) balances.set(id, balance + charged * (balance / credit));
    for (const [id, amount] of charges) { add(balances, id, -amount); add(owedInterest, id, amount); }
  };

  const eventDays = [...new Set([...expensesByDay.keys(), ...paymentsByDay.keys()])].sort();
  let day = eventDays[0] || today;
  for (; day < today; day = addDays(day, 1)) {
    applyDay(day);
    const period = periods.find((item) => item.startedOn <= day && (!item.endedOn || day < item.endedOn));
    if (period) accrueNight(day, period);
  }
  applyDay(today);

  const rounded = roundConserving(balances);
  const interest = new Map([...owedInterest].map(([id, amount]) => [id, Math.min(Math.round(amount), Math.max(0, -(rounded.get(id) || 0)))]));
  return { ...settleBalances(rounded), owedInterest: Object.fromEntries(interest) as Record<string, number> };
}
