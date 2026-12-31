import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { buildHeldItems, matchPosProduct, normalizeBdPhone } from "./online-order";

const products = [
  { id: "d30", name: "Dibedex 500 mg 30 Capsules", sku: null },
  { id: "d60", name: "Dibedex 500 mg 60 Capsules", sku: null },
  { id: "d90", name: "Dibedex 500 mg 90 Capsules", sku: null },
  { id: "art", name: "Arthodex 250", sku: "arthodex-250" },
];

describe("normalizeBdPhone", () => {
  it("normalizes +880 / 880 / local forms", () => {
    assert.equal(normalizeBdPhone("+8801712345678"), "01712345678");
    assert.equal(normalizeBdPhone("01712-345678"), "01712345678");
    assert.equal(normalizeBdPhone("123"), "");
  });
});

describe("matchPosProduct", () => {
  it("matches Dibedex packs by capsule count, never the wrong pack", () => {
    assert.equal(
      matchPosProduct({ key: "dibedex-p30", name: "Dibedex 500 mg", detail: "৩০ Capsules", qty: 1, unit_price: 350 }, products)?.id,
      "d30",
    );
    assert.equal(
      matchPosProduct({ key: "dibedex-p60", name: "Dibedex 500 mg", detail: "৬০ Capsules", qty: 1, unit_price: 650 }, products)?.id,
      "d60",
    );
    assert.equal(
      matchPosProduct({ key: "dibedex-p90", name: "Dibedex 500 mg", detail: "৯০ Capsules", qty: 1, unit_price: 950 }, products)?.id,
      "d90",
    );
    // Only the 30 pack in POS → a 60 order stays unmapped instead of substituting.
    assert.equal(
      matchPosProduct({ key: "dibedex-p60", name: "Dibedex 500 mg", qty: 1, unit_price: 650 }, [products[0]]),
      null,
    );
  });

  it("matches other catalog items by sku/name and leaves unknowns unmapped", () => {
    assert.equal(
      matchPosProduct({ key: "arthodex-250", name: "Arthodex", qty: 1, unit_price: 100 }, products)?.id,
      "art",
    );
    assert.equal(
      matchPosProduct({ key: "unknown-xyz", name: "Unknown XYZ", qty: 1, unit_price: 100 }, products),
      null,
    );
  });
});

describe("buildHeldItems", () => {
  it("adds delivery as its own line and totals items + delivery once", () => {
    const r = buildHeldItems(
      {
        source: "dibedex.com",
        external_ref: "order-1",
        customer: { name: "Test", phone: "01712345678" },
        items: [{ key: "dibedex-p30", name: "Dibedex 500 mg", detail: "৩০ Capsules", qty: 2, unit_price: 350 }],
        delivery_charge: 80,
        total: 780,
      },
      products,
    );
    assert.equal(r.subtotal, 700);
    assert.equal(r.total, 780);
    assert.equal(r.items.length, 2);
    assert.equal(r.items[1].name, "Delivery charge");
    assert.deepEqual(r.unmapped, []);
  });
});
