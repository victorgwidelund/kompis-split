import test from "node:test";
import assert from "node:assert/strict";
import { isPrintedName, printedAmounts, verifyAssistAnswer } from "../dist/receipt-assist.js";

const ocrText = "Provbaren\n1x Ljus lager 85.00 SEK\nStor\n5x Ljus lager 1 725.00 SEK\nPitcher\n1x Dricks 91.00 SEK\nTotalt 1 901.00 SEK\nTotal Moms 362.00 SEK";
const input = { ocrText, totalOre: 190_100, expectedOre: [190_100] };
const row = (quantity, name, row_total) => ({ quantity, name, row_total });
const answer = (items, total = 1901) => ({ merchant: "Provbaren", total, items });

test("printed amounts include both readings of a possible thousands group", () => {
  const amounts = printedAmounts(ocrText);
  for (const ore of [8_500, 172_500, 72_500, 9_100, 190_100]) assert.ok(amounts.has(ore), String(ore));
  assert.equal(amounts.has(100_000), false);
});

test("a correct answer backed by the OCR text is trusted", () => {
  const reading = verifyAssistAnswer(answer([row(1, "Ljus lager Stor", 85), row(5, "Ljus lager Pitcher", 1725), row(1, "Dricks", 91)]), input);
  assert.equal(reading.trusted, true);
  assert.equal(reading.merchant, "Provbaren");
});

test("a lost thousand is restored only when it is printed and makes the sum right", () => {
  const reading = verifyAssistAnswer(answer([row(1, "Ljus lager Stor", 85), row(5, "Ljus lager Pitcher", 725), row(1, "Dricks", 91)]), input);
  assert.deepEqual(reading.rows.map((item) => item.amountOre), [8_500, 172_500, 9_100]);
});

test("a row invented to make the sum fit is refused", () => {
  const items = [row(1, "Ljus lager Stor", 85), row(1, "Dricks", 91)];
  assert.equal(verifyAssistAnswer(answer([...items, row(1, "Totalt", 1725)]), input), null);
  assert.equal(verifyAssistAnswer(answer([...items, row(1, "Hummerplatå", 1000), row(2, "Champagne", 725)]), input), null);
});

test("a sum that does not match is refused, and so is a total that is not printed", () => {
  assert.equal(verifyAssistAnswer(answer([row(1, "Ljus lager", 85)]), input), null);
  assert.equal(verifyAssistAnswer(answer([row(1, "Ljus lager", 500)], 500), { ocrText, totalOre: null, expectedOre: [] }), null);
});

test("a tip on top of the total is dropped, one inside it is kept", () => {
  const text = "Kaffe 50.00\nBulle 40.00\nTotal 90.00\nKort 100.00\n(Tip 10.00)";
  const reading = verifyAssistAnswer(answer([row(1, "Kaffe", 50), row(1, "Bulle", 40), row(1, "Tip", 10)], 90), { ocrText: text, totalOre: 9_000, expectedOre: [9_000] });
  assert.deepEqual(reading.rows.map((item) => item.name), ["Kaffe", "Bulle"]);
});

test("rows the OCR could not read are used but marked for review", () => {
  const text = "Provbaren\n1x Ljus fager 5.00 5K\n5x Ljus lager 1 725.00\n1x DrEcke GF.00\nTotalt 1 901.00";
  const reading = verifyAssistAnswer(answer([row(1, "Ljus lager Stor", 85), row(5, "Ljus lager Pitcher", 1725), row(1, "Dricks", 91)]), { ...input, ocrText: text });
  assert.equal(reading.trusted, false);
});

test("a misread total is replaced only by a printed one that the rows add up to, and never silently", () => {
  const text = "Pasta 2 160.00\nVin 340.00\nTotalt 50.00\nKort 2 500.00";
  const reading = verifyAssistAnswer(answer([row(1, "Pasta", 2160), row(1, "Vin", 340)], 2500), { ocrText: text, totalOre: 5_000, expectedOre: [5_000] });
  assert.equal(reading.totalOre, 250_000);
  assert.equal(reading.trusted, false);
  assert.equal(verifyAssistAnswer(answer([row(1, "Pasta", 2160), row(1, "Vin", 340)], 2500), { ocrText: "Pasta 2 160.00\nVin 340.00\nTotalt 50.00", totalOre: 5_000, expectedOre: [5_000] }), null);
});

test("malformed answers never throw", () => {
  for (const value of [null, 3, {}, { items: [] }, { items: [null] }, { items: [{ name: "x", row_total: "abc" }] }]) assert.equal(verifyAssistAnswer(value, input), null);
  assert.equal(isPrintedName("Hittepåvara", ocrText), false);
});
