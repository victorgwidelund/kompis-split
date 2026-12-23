import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { parseReceiptText } from "../dist/receipt-ocr.js";

// Invented receipts in the layouts Swedish chains, restaurants and kiosks actually print: columns,
// count on its own row, bare leading counts, "490:-", whole kronor, weights, discounts, duplicates.
const layouts = JSON.parse(await readFile(new URL("./receipt-layouts.json", import.meta.url), "utf8"));
const now = new Date("2026-12-23T12:00:00Z");
const key = (name) => name.toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");

for (const layout of layouts) test(`receipt layout: ${layout.id}`, () => {
  const result = parseReceiptText(layout.text.join("\n"), now);
  assert.match(result.title || "", new RegExp(layout.merchant, "i"));
  assert.equal(result.amount, layout.total);
  assert.equal(result.expenseDate, layout.date);
  assert.deepEqual(result.items.map((item) => [key(item.name), item.quantity, item.amount]), layout.items.map(([name, quantity, amount]) => [key(name), quantity, amount]));
});

test("a time after a date, an order number and a street number never become items", () => {
  const { items } = parseReceiptText("Kafé Test\nStorgatan 114\nOrder 341\n09 dec 2026 kl 12.31\nKaffe 25,00\nTotalt 25,00", now);
  assert.deepEqual(items, [{ name: "Kaffe", quantity: 1, amount: "25.00" }]);
});

test("an unproven count below a name does not change the item", () => {
  const { items } = parseReceiptText("Kafé Test\nKaffe 25,00\n3 x 9,00\nTotalt 25,00", now);
  assert.deepEqual(items, [{ name: "Kaffe", quantity: 1, amount: "25.00" }]);
});

test("a bank app screenshot is one payment, not earned points or fees", () => {
  const result = parseReceiptText("15:15\nPlånbok\nX\nTrattoria Prova\n- 1 448,54 kr\nIgår, 13:26\nDela kostnad\nPlats\nRoma, Italien\nKort Mastercard ..0000\nBetalning från Personligt · SEK\nKontoutdrag Hämta\nIntjänade RevPoints 2,96\nAvgifter 6,80 kr", now);
  assert.equal(result.title, "Trattoria Prova");
  assert.equal(result.amount, "1448.54");
  assert.equal(result.expenseDate, "2026-12-22");
  assert.deepEqual(result.items, [{ name: "Trattoria Prova", quantity: 1, amount: "1448.54" }]);
});

test("a postcode and a large order number are not prices", () => {
  const { items, title } = parseReceiptText("Provgrillen\nHolländargatan 2\n111 36\nStockholm\n4931\nÄTA HÄR\nNotanummer 4931 2026-11-12 11:14\n2 Meny Dubbel 298.00\nFries", now);
  assert.equal(title, "Provgrillen");
  assert.deepEqual(items, [{ name: "Meny Dubbel", quantity: 2, amount: "298.00" }]);
});

test("a measured drink's nested count is read when the arithmetic proves it", () => {
  const { items } = parseReceiptText("Provkrogen\nFernet 272.00\n2 st * (4 cl * 34,00 kr/cl)\nATT BETALA 272,00", now);
  assert.deepEqual(items, [{ name: "Fernet", quantity: 2, amount: "272.00" }]);
});

test("terminal status lines are never the merchant, and a tip inside the total is a row", () => {
  const result = parseReceiptText("KÖP\nGODKÄNT\n1x Lager Stor 85.00 SEK\n5x Lager Pitcher 1 725.00 SEK\n1x Dricks 91.00 SEK\nTotalt 1 901.00 SEK", now);
  assert.equal(result.title, null);
  assert.deepEqual(result.items.map((item) => [item.name, item.quantity, item.amount]), [["Lager Stor", 1, "85.00"], ["Lager Pitcher", 5, "1725.00"], ["Dricks", 1, "91.00"]]);
});
