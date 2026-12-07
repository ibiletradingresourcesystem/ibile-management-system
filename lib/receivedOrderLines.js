/**
 * What was received is what is paid for.
 *
 * A purchase order is raised from the order as placed. When the stock is booked in on the receive
 * screen, what came may differ: fewer cartons, an item that did not come, a price that was not the
 * one agreed, a product added because it came too. The purchase order's lines and total are then
 * rewritten from the receipt, so the payment tracker asks for what was received, not what was
 * ordered. The order as placed is kept on each line (orderedQuantity, orderedTotal).
 *
 * The receive screen works in stock units (a carton of 12 bottles booked as 12 bottles; single cans
 * booked into their carton) and says which order line(s) each received line came from. A line keeps
 * the order's own unit where it can: 30 bottles of an order placed in cartons of 12 is 2.5 cartons.
 */
import { childQtyToParentQty, isDerivedChild } from "@/lib/packUnits";

const roundMoney = (value) => Math.round((Number(value) || 0) * 100) / 100;
const roundQty = (value) => Math.round((Number(value) || 0) * 10000) / 10000;
const packSizeOf = (line) => (Number(line?.supplyPackSize) > 1 ? Number(line.supplyPackSize) : 1);
const lineTotal = (line) => roundMoney(line?.total ?? (Number(line?.quantity) || 0) * (Number(line?.price) || 0));

/**
 * @param {Array} poLines  the purchase order's lines (each with _id, productId, quantity, price, …)
 * @param {Array} received the receive screen's lines: { productId, quantity, costPrice, poLineIds }, in
 *                         stock units of the product they were booked into
 * @param {Map}   products product id → { _id, name, isChildProduct, parentProduct, packType, unitsPerChild,
 *                         qtyPerPack }, for the order lines' products, their packs, and what was received
 * @returns {{ lines: Array, total: number, orderedTotal: number, changed: boolean }}
 */
export function receivedOrderLines(poLines = [], received = [], products = new Map()) {
  const orderedTotal = roundMoney(poLines.reduce((sum, line) => sum + lineTotal(line), 0));
  if (received.length === 0) return { lines: poLines, total: orderedTotal, orderedTotal, changed: false };

  const product = (id) => products.get(String(id || "")) || null;
  // Where an order line's stock goes (a single can goes into its carton), and how many stock units
  // one of its order units is (a carton of 12 is 12; a can is 1/24 of a carton)
  const targetOf = (line) => {
    const own = product(line.productId);
    if (own && isDerivedChild(own)) {
      const parent = product(own.parentProduct);
      if (parent) return { id: String(parent._id), perUnit: packSizeOf(line) * childQtyToParentQty(1, own, parent) };
    }
    return { id: String(line.productId || ""), perUnit: packSizeOf(line) };
  };

  const byId = new Map(poLines.map((line) => [String(line._id), line]));
  const groups = new Map(); // first order line id → { poLines: Set, received: [] }
  const extras = new Map(); // product id → received lines with no order line
  const groupFor = (ids) => {
    const key = ids[0];
    if (!groups.has(key)) groups.set(key, { poLines: new Set(), received: [] });
    const group = groups.get(key);
    ids.forEach((lineId) => group.poLines.add(lineId));
    return group;
  };

  for (const line of received) {
    const linked = (Array.isArray(line.poLineIds) ? line.poLineIds : []).map(String).filter((lineId) => byId.has(lineId)).sort();
    if (linked.length > 0) {
      groupFor(linked).received.push(line);
      continue;
    }
    // Not from an order line (added on the receive screen, or sent by an older screen): it joins the
    // order line for the same product, or is a product of its own
    const sameProduct = poLines.filter((poLine) => targetOf(poLine).id === String(line.productId)).map((poLine) => String(poLine._id)).sort();
    if (sameProduct.length > 0) {
      groupFor(sameProduct).received.push(line);
    } else {
      const key = String(line.productId);
      if (!extras.has(key)) extras.set(key, []);
      extras.get(key).push(line);
    }
  }

  const covered = new Set();
  const lines = [];
  for (const poLine of poLines) {
    const lineId = String(poLine._id);
    if (covered.has(lineId)) continue;
    const group = [...groups.values()].find((candidate) => candidate.poLines.has(lineId));
    const base = typeof poLine.toObject === "function" ? poLine.toObject() : { ...poLine };
    if (!group) {
      // Ordered, and nothing came
      lines.push({ ...base, orderedQuantity: base.orderedQuantity ?? (Number(base.quantity) || 0), orderedTotal: base.orderedTotal ?? lineTotal(base), quantity: 0, total: 0 });
      covered.add(lineId);
      continue;
    }
    // Every order line in the group becomes one line, in the first one's unit
    const members = [...group.poLines].map((memberId) => byId.get(memberId)).filter(Boolean);
    members.forEach((member) => covered.add(String(member._id)));
    const perUnit = targetOf(poLine).perUnit || 1;
    const stockIn = group.received.reduce((sum, line) => sum + (Number(line.quantity) || 0), 0);
    const value = group.received.reduce((sum, line) => sum + (Number(line.quantity) || 0) * (Number(line.costPrice) || 0), 0);
    const quantity = roundQty(stockIn / perUnit);
    const ordered = members.reduce((sum, member) => sum + (Number(member.orderedQuantity ?? member.quantity) || 0) * (targetOf(member).perUnit || 1), 0) / perUnit;
    lines.push({
      ...base,
      quantity,
      price: quantity > 0 ? roundMoney(value / quantity) : roundMoney(base.price),
      total: roundMoney(value),
      orderedQuantity: roundQty(ordered),
      orderedTotal: roundMoney(members.reduce((sum, member) => sum + (Number(member.orderedTotal ?? lineTotal(member)) || 0), 0)),
    });
  }

  // Products that came with the delivery though they were not on the order
  for (const [productId, receivedLines] of extras) {
    const quantity = receivedLines.reduce((sum, line) => sum + (Number(line.quantity) || 0), 0);
    const value = receivedLines.reduce((sum, line) => sum + (Number(line.quantity) || 0) * (Number(line.costPrice) || 0), 0);
    lines.push({
      productId,
      name: product(productId)?.name || "Product received",
      quantity: roundQty(quantity),
      price: quantity > 0 ? roundMoney(value / quantity) : 0,
      total: roundMoney(value),
      supplyPackSize: 1,
      supplyPackLabel: "",
      orderedQuantity: 0,
      orderedTotal: 0,
    });
  }

  const total = roundMoney(lines.reduce((sum, line) => sum + (Number(line.total) || 0), 0));
  return { lines, total, orderedTotal, changed: Math.abs(total - orderedTotal) >= 0.01 || lines.some((line) => line.quantity !== line.orderedQuantity) };
}
