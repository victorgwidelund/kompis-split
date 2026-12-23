import test from "node:test";
import assert from "node:assert/strict";
import { addDays, balancesWithInterest, toStockholmDate } from "../dist/interest.js";

const people = [{ id: 1 }, { id: 2 }, { id: 3 }];
const start = "2026-01-01";
const rates = [{ validFrom: "2020-01-01", ratePercent: 10 }];
const always = [{ startedOn: "2020-01-01", endedOn: null }];
// Person 1 pays, person 2 owes all of it.
const loan = (amountCents, registeredOn = start, expenseDate = null) => ({ registeredOn, expenseDate, payerId: 1, amountCents, shares: [{ participantId: 2, amountCents }] });
const run = (overrides) => balancesWithInterest({ participants: people, expenses: [loan(100_000)], payments: [], periods: always, rates, today: start, ...overrides });
const sum = (balances) => Object.values(balances).reduce((total, value) => total + value, 0);

test("the first 30 days are free and interest starts after them", () => {
  assert.equal(run({ today: addDays(start, 30) }).settlements[0].amountCents, 100_000);
  const after = run({ today: addDays(start, 40) });
  assert.equal(after.settlements[0].amountCents, Math.round(100_000 * 1.1 ** (10 / 365)));
  assert.equal(after.owedInterest[2], after.settlements[0].amountCents - 100_000);
});

test("one year past the free period costs exactly the yearly rate", () => {
  assert.equal(run({ today: addDays(start, 395) }).settlements[0].amountCents, 110_000);
});

test("a later expense date extends the free period, an earlier one is not retroactive", () => {
  assert.equal(run({ expenses: [loan(100_000, start, "2026-03-01")], today: "2026-03-31" }).settlements[0].amountCents, 100_000);
  assert.equal(run({ expenses: [loan(100_000, start, "2025-01-01")], today: addDays(start, 30) }).settlements[0].amountCents, 100_000);
});

test("switching interest on gives old debts 30 days, switching it off keeps what accrued", () => {
  const on = "2026-06-01";
  assert.equal(run({ periods: [{ startedOn: on, endedOn: null }], today: addDays(on, 30) }).settlements[0].amountCents, 100_000);
  const closed = [{ startedOn: on, endedOn: addDays(on, 60) }];
  const atClose = run({ periods: closed, today: addDays(on, 60) }).settlements[0].amountCents;
  assert.ok(atClose > 100_000);
  assert.equal(run({ periods: closed, today: addDays(on, 500) }).settlements[0].amountCents, atClose);
});

test("paying the shown amount settles for good, also inside the free period", () => {
  for (const days of [10, 200]) {
    const paidOn = addDays(start, days);
    const { amountCents } = run({ today: paidOn }).settlements[0];
    const result = run({ payments: [{ paidOn, fromId: 2, toId: 1, amountCents }], today: addDays(paidOn, 2000) });
    assert.deepEqual(result.settlements, []);
    assert.deepEqual(result.balances, { 1: 0, 2: 0, 3: 0 });
  }
});

test("a partial payment lowers the interest", () => {
  const today = addDays(start, 395);
  const full = run({ today }).owedInterest[2];
  const partial = run({ today, payments: [{ paidOn: addDays(start, 5), fromId: 2, toId: 1, amountCents: 50_000 }] });
  assert.equal(partial.settlements[0].amountCents, 55_000);
  assert.equal(partial.owedInterest[2], full / 2);
});

test("a payment covers the old debt first, so a new expense keeps its free days", () => {
  const second = addDays(start, 100);
  const owed = run({ today: second }).settlements[0].amountCents;
  const result = run({ expenses: [loan(100_000), loan(40_000, second)], payments: [{ paidOn: second, fromId: 2, toId: 1, amountCents: owed }], today: addDays(second, 30) });
  assert.equal(result.settlements[0].amountCents, 40_000);
});

test("a new rate only affects the nights after it", () => {
  const change = addDays(start, 100);
  const before = run({ today: change });
  const after = run({ today: change, rates: [...rates, { validFrom: change, ratePercent: 0 }] });
  assert.deepEqual(after.balances, before.balances);
  assert.deepEqual(run({ today: addDays(change, 500), rates: [...rates, { validFrom: change, ratePercent: 0 }] }).balances, before.balances);
});

test("balances always add up to zero in whole öre and the result is deterministic", () => {
  let seed = 7;
  const random = (max) => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed % max; };
  for (let round = 0; round < 60; round += 1) {
    const expenses = Array.from({ length: 1 + random(8) }, () => {
      const parts = [random(9_999), random(9_999), 1 + random(9_999)];
      return { registeredOn: addDays(start, random(200)), expenseDate: null, payerId: 1 + random(3), amountCents: parts.reduce((a, b) => a + b, 0), shares: parts.map((amountCents, index) => ({ participantId: index + 1, amountCents })) };
    });
    const payments = Array.from({ length: random(4) }, () => { const fromId = 1 + random(3); return { paidOn: addDays(start, random(300)), fromId, toId: (fromId % 3) + 1, amountCents: 1 + random(9_999) }; });
    const input = { expenses, payments, today: addDays(start, 100 + random(900)) };
    const result = run(input);
    assert.equal(sum(result.balances), 0);
    assert.ok(Object.values(result.balances).every(Number.isInteger));
    assert.deepEqual(run(input), result);
  }
});

test("calendar days follow Stockholm, not UTC", () => {
  assert.equal(toStockholmDate("2026-06-30T22:30:00Z"), "2026-07-01");
  assert.equal(toStockholmDate("2026-12-31T22:30:00Z"), "2026-12-31");
});
