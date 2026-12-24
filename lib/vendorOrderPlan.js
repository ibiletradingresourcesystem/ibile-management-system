/**
 * A suggested order for one vendor: how many of each product it supplies to order now.
 *
 * The quantities are worked out here, not by the AI, which gets arithmetic wrong (see
 * lib/ai/restockAdvisor.js). For each product the vendor supplies:
 *
 *   sales rate   the last 30 days, the last 7 weighing in so a product picking up or slowing down
 *                shows it; a product younger than 30 days is read over its own life
 *   season       the same weeks last year against the 30 days before them, where there is a
 *                year of sales; otherwise the AI's judgement of the coming weeks (Christmas,
 *                Easter, Ramadan and Eid, back to school, the rains), kept between ½ and 2×
 *   need         enough to last until the delivery arrives and then the cover period, with a
 *                few days' safety, kept within the product's min and max stock, less what is on
 *                the shelf and what is already on order (from any vendor)
 *   shelf life   a product that keeps only a short while (from its expiry batches) is ordered
 *                for no longer than it keeps
 *   packs        rounded up to whole packs the way this vendor supplies it
 *
 * The order records say how long this vendor takes to deliver (order to receipt), how often the
 * shop orders from them, and what was ordered last time. A new product with little selling yet is
 * suggested at its usual order. A product with stock that has not sold in its dead-stock window
 * (lib/ai/shopRules.js) is suggested at 0.
 *
 * Every line carries the figures behind it, so the person ordering can see why and change it.
 */
import mongoose from "mongoose";
import { mongooseConnect } from "@/lib/mongodb";
import Vendor from "@/models/Vendor";
import Product from "@/models/Product";
import StockOrder, { isOnOrder } from "@/models/StockOrder";
import PurchaseOrder from "@/models/PurchaseOrder";
import StockMovement from "@/models/StockMovement";
import ExpiryBatch from "@/models/ExpiryBatch";
import Transaction from "@/models/Transactions";
import { childQtyToParentQty, getPackSize, isDerivedChild, isPackProduct } from "@/lib/packUnits";
import { getSupplyPackLabel, getSupplyPackSize } from "@/lib/supplyPacks";
import { DEAD_STOCK_DAYS, LONG_LIFE_DEAD_STOCK_DAYS, SHOP_RULES_FOR_AI } from "@/lib/ai/shopRules";
import { longLifeCategoryKeys } from "@/lib/analytics/inventoryAnalytics";
import { generateAIText } from "@/lib/ai/provider";

export const DEFAULT_COVER_DAYS = 14;
export const DEFAULT_LEAD_DAYS = 5;
const SAFETY_DAYS = 3;
const SEASON_MIN = 0.5;
const SEASON_MAX = 2;
/** An order still on order this long after it was placed is not counted as coming. */
const ON_ORDER_MAX_DAYS = 60;
const DAY = 86400000;
const EPSILON = 1e-9;

const round1 = (value) => Math.round((Number(value) || 0) * 10) / 10;
const clampSeason = (value) => Math.min(SEASON_MAX, Math.max(SEASON_MIN, Number(value) || 1));
const median = (values) => {
  const list = values.filter((value) => Number.isFinite(value)).sort((a, b) => a - b);
  if (list.length === 0) return null;
  const middle = Math.floor(list.length / 2);
  return list.length % 2 ? list[middle] : (list[middle - 1] + list[middle]) / 2;
};
const dayKey = (date) => new Date(date).toISOString().slice(0, 10);
const plural = (count, word) => `${count} ${word}${Number(count) === 1 ? "" : "s"}`;

/** How long this vendor takes from order to delivery, and how often they are ordered from. */
function readOrderRecords(stockOrders, purchaseOrders) {
  const fromStockOrders = stockOrders.map((order) => ({
    placed: order.date || order.createdAt,
    received: order.stage === "Received" ? order.receivedAt : null,
    lines: order.products || [],
  }));
  // A purchase order raised by receiving a stock order is that same order
  const direct = purchaseOrders
    .filter((order) => !order.stockOrderId)
    .map((order) => ({ placed: order.date || order.createdAt, received: order.receivedAt || null, lines: order.products || [] }));
  const orders = [...fromStockOrders, ...direct].filter((order) => order.placed).sort((a, b) => new Date(b.placed) - new Date(a.placed));

  const leadSamples = orders
    .filter((order) => order.received)
    .map((order) => (new Date(order.received) - new Date(order.placed)) / DAY)
    .filter((days) => days >= 0 && days <= 60)
    .slice(0, 10);
  const leadMedian = leadSamples.length >= 2 ? median(leadSamples) : null;

  const days = [...new Set(orders.map((order) => dayKey(order.placed)))].sort();
  const gaps = [];
  for (let index = 1; index < days.length; index += 1) gaps.push((new Date(days[index]) - new Date(days[index - 1])) / DAY);
  const cycle = days.length >= 3 ? median(gaps.slice(-10)) : null;

  return {
    orders,
    lead: leadMedian === null
      ? { days: DEFAULT_LEAD_DAYS, fromRecords: false, samples: leadSamples.length }
      : { days: Math.max(1, Math.round(leadMedian)), fromRecords: true, samples: leadSamples.length },
    cycleDays: cycle === null ? null : Math.max(1, Math.round(cycle)),
    lastOrderedAt: orders[0]?.placed || null,
  };
}

/** What has been ordered of one vendor line before, in this line's packs. */
function orderHistoryFor(orders, productId, supplySize) {
  const entries = [];
  for (const order of orders) {
    for (const line of order.lines) {
      if (String(line.productId || "") !== productId || !(Number(line.quantity) > 0)) continue;
      const units = Number(line.quantity) * (Number(line.supplyPackSize) > 1 ? Number(line.supplyPackSize) : 1);
      entries.push({ at: order.placed, packs: units / supplySize });
    }
  }
  if (entries.length === 0) return null;
  const recent = entries.slice(0, 5);
  return {
    timesOrdered: entries.length,
    lastAt: entries[0].at,
    lastPacks: round1(entries[0].packs),
    usualPacks: round1(recent.reduce((sum, entry) => sum + entry.packs, 0) / recent.length),
  };
}

/**
 * The plan before the AI: every line with its figures, and the season factors still to be asked
 * for (where there is no year of sales).
 */
export async function buildVendorOrderBase(vendorId, { coverDays = DEFAULT_COVER_DAYS, now = new Date(), marketVendor = null } = {}) {
  await mongooseConnect();
  // Market buying (lib/market.js) passes its own product lines: it has no order records, nothing to
  // wait for (it is bought in person), and `unitSize` says how many stock units one of its units is
  const vendor = marketVendor || (await Vendor.findById(vendorId).select("companyName vendorRep repPhone email products").lean());
  if (!vendor) return null;

  const cover = Math.min(120, Math.max(1, Math.round(Number(coverDays) || DEFAULT_COVER_DAYS)));
  const lineIds = (vendor.products || []).map((entry) => String(entry.product || "")).filter((id) => mongoose.isValidObjectId(id));
  const [lineProducts, stockOrders, purchaseOrders, longLife] = await Promise.all([
    Product.find({ _id: { $in: lineIds } })
      .select("name quantity minStock maxStock costPrice category packType qtyPerPack isChildProduct parentProduct unitsPerChild isArchived isStockManaged createdAt")
      .lean(),
    marketVendor ? [] : StockOrder.find({ vendor: vendorId }).select("date createdAt stage reason receivedAt products").sort({ date: -1 }).limit(60).lean(),
    marketVendor ? [] : PurchaseOrder.find({ vendor: vendorId }).select("date createdAt receivedAt receivedStatus stockOrderId products").sort({ date: -1 }).limit(60).lean(),
    longLifeCategoryKeys(),
  ]);
  const records = readOrderRecords(stockOrders, purchaseOrders);
  if (marketVendor) records.lead = { days: 0, fromRecords: false, samples: 0 };
  const lead = records.lead.days;

  // Each line's stock lives on its own product, or on its pack for a child (a single can)
  const productById = new Map(lineProducts.map((product) => [String(product._id), product]));
  const parentIds = lineProducts.filter(isDerivedChild).map((product) => String(product.parentProduct));
  const parents = parentIds.length
    ? await Product.find({ _id: { $in: parentIds } })
      .select("name quantity minStock maxStock costPrice category packType qtyPerPack isArchived isStockManaged createdAt")
      .lean()
    : [];
  for (const parent of parents) productById.set(String(parent._id), parent);
  const stockIdOf = (product) => String(isDerivedChild(product) ? product.parentProduct : product._id);
  const stockIds = [...new Set(lineProducts.map(stockIdOf))];
  const stockObjectIds = stockIds.map((id) => new mongoose.Types.ObjectId(id));

  // Every child of those, whose sales empty the same shelf
  const children = stockIds.length
    ? await Product.find({ parentProduct: { $in: stockObjectIds }, isChildProduct: true, packType: { $ne: "pack" } })
      .select("parentProduct unitsPerChild isChildProduct packType")
      .lean()
    : [];
  for (const child of children) if (!productById.has(String(child._id))) productById.set(String(child._id), child);
  const salesIds = [...stockObjectIds, ...children.map((child) => child._id)];

  // Sales: the last 7, 30 and 90 days, and last year's same weeks with the 30 days before them
  const horizon = lead + cover;
  const t7 = new Date(now.getTime() - 7 * DAY);
  const t30 = new Date(now.getTime() - 30 * DAY);
  const t90 = new Date(now.getTime() - 90 * DAY);
  const lyStart = new Date(now.getTime() - 365 * DAY);
  const lyEnd = new Date(lyStart.getTime() + horizon * DAY);
  const lyBefore = new Date(lyStart.getTime() - 30 * DAY);
  const since = new Date(Math.min(lyBefore.getTime(), now - (LONG_LIFE_DEAD_STOCK_DAYS + 1) * DAY));
  const inRange = (from, to) => ({ $cond: [{ $and: [{ $gte: ["$at", from] }, { $lt: ["$at", to] }] }, "$qty", 0] });
  // The recent windows run on past now, so a sale stamped by a till whose clock is a little ahead counts
  const openEnd = new Date(now.getTime() + DAY);

  const [salesRows, onOrderStock, onOrderPurchases, receipts, recordedBatches] = await Promise.all([
    salesIds.length
      ? Transaction.aggregate([
        { $match: { status: { $in: ["completed", "credit"] }, subStatus: { $ne: "void" }, createdAt: { $gte: since }, "items.productId": { $in: salesIds } } },
        { $unwind: "$items" },
        { $match: { "items.productId": { $in: salesIds } } },
        { $project: { productId: "$items.productId", qty: { $ifNull: ["$items.qty", "$items.quantity"] }, at: "$createdAt" } },
        {
          $group: {
            _id: "$productId",
            d7: { $sum: inRange(t7, openEnd) },
            d30: { $sum: inRange(t30, openEnd) },
            d90: { $sum: inRange(t90, openEnd) },
            lyAhead: { $sum: inRange(lyStart, lyEnd) },
            lyBefore: { $sum: inRange(lyBefore, lyStart) },
            first: { $min: "$at" },
            last: { $max: "$at" },
          },
        },
      ])
      : [],
    // On order, from any vendor
    StockOrder.find({ "products.productId": { $in: lineIds.map((id) => new mongoose.Types.ObjectId(id)) }, createdAt: { $gte: new Date(now - ON_ORDER_MAX_DAYS * DAY) } })
      .select("stage reason products")
      .lean(),
    PurchaseOrder.find({
      "products.productId": { $in: lineIds.map((id) => new mongoose.Types.ObjectId(id)) },
      receivedStatus: { $ne: "Received" },
      stockOrderId: null,
      date: { $gte: new Date(now - ON_ORDER_MAX_DAYS * DAY) },
    })
      .select("products")
      .lean(),
    // How long a product keeps: expiry against the day it came in
    StockMovement.aggregate([
      { $match: { reason: "Restock", "products.productId": { $in: stockObjectIds }, "products.expiryDate": { $ne: null } } },
      { $sort: { dateReceived: -1 } },
      { $limit: 300 },
      { $unwind: "$products" },
      { $match: { "products.productId": { $in: stockObjectIds }, "products.expiryDate": { $ne: null } } },
      { $project: { productId: "$products.productId", expiryDate: "$products.expiryDate", at: { $ifNull: ["$dateReceived", "$createdAt"] } } },
    ]),
    ExpiryBatch.find({ productId: { $in: stockObjectIds } }).select("productId expiryDate createdAt").lean(),
  ]);

  // In each shelf's own stock unit (packs for a pack): a child's sales and orders converted
  const toStockUnits = (productId, quantity) => {
    const product = productById.get(String(productId));
    if (product && isDerivedChild(product)) {
      const parent = productById.get(String(product.parentProduct));
      return { stockId: String(product.parentProduct), quantity: childQtyToParentQty(quantity, product, parent) };
    }
    return { stockId: String(productId), quantity: Number(quantity) || 0 };
  };

  const sales = new Map();
  for (const row of salesRows) {
    const { stockId } = toStockUnits(row._id, 0);
    const entry = sales.get(stockId) || { d7: 0, d30: 0, d90: 0, lyAhead: 0, lyBefore: 0, first: null, last: null };
    for (const key of ["d7", "d30", "d90", "lyAhead", "lyBefore"]) entry[key] += toStockUnits(row._id, row[key]).quantity;
    if (row.first && (!entry.first || row.first < entry.first)) entry.first = row.first;
    if (row.last && (!entry.last || row.last > entry.last)) entry.last = row.last;
    sales.set(stockId, entry);
  }

  const onOrder = new Map();
  const addOnOrder = (line) => {
    if (!line.productId || !(Number(line.quantity) > 0)) return;
    const units = Number(line.quantity) * (Number(line.supplyPackSize) > 1 ? Number(line.supplyPackSize) : 1);
    const { stockId, quantity } = toStockUnits(line.productId, units);
    onOrder.set(stockId, (onOrder.get(stockId) || 0) + quantity);
  };
  for (const order of onOrderStock) if (isOnOrder(order)) (order.products || []).forEach(addOnOrder);
  for (const order of onOrderPurchases) (order.products || []).forEach(addOnOrder);

  const shelfLifeSamples = new Map();
  const addShelfLife = (productId, expiry, from) => {
    const days = (new Date(expiry) - new Date(from)) / DAY;
    if (!(days > 0 && days < 3650)) return;
    const key = String(productId);
    if (!shelfLifeSamples.has(key)) shelfLifeSamples.set(key, []);
    shelfLifeSamples.get(key).push(days);
  };
  receipts.forEach((row) => addShelfLife(row.productId, row.expiryDate, row.at));
  recordedBatches.forEach((batch) => addShelfLife(batch.productId, batch.expiryDate, batch.createdAt));

  const lines = [];
  const coveredStock = new Map(); // a shelf two vendor lines share is ordered once
  // A line ordering the shelf's own product goes first, so it carries the order
  const vendorLines = [...(vendor.products || [])].sort((a, b) => {
    const own = (entry) => {
      const product = productById.get(String(entry.product || ""));
      return product && !isDerivedChild(product) ? 0 : 1;
    };
    return own(a) - own(b);
  });

  for (const entry of vendorLines) {
    const productId = String(entry.product || "");
    const product = productById.get(productId);
    const base = {
      productId,
      name: entry.productName || product?.name || "",
      price: Number(entry.price) || 0,
      supplyPackSize: 1,
      supplyPackLabel: "",
      packs: 0,
      cost: 0,
      reason: "",
      flags: [],
      seasonFactor: 1,
      seasonSource: null,
      seasonReason: "",
    };
    if (!product || product.isArchived || product.isStockManaged === false) {
      lines.push({ ...base, reason: !product ? "Not linked to a product in the catalogue, so there is no sales record." : "Archived or not stock-managed.", flags: ["no-data"] });
      continue;
    }

    const supplySize = marketVendor ? (Number(entry.unitSize) > 0 ? Number(entry.unitSize) : 1) : getSupplyPackSize(entry, product);
    const supplyLabel = supplySize > 1 ? getSupplyPackLabel(entry) : "";
    const stockId = stockIdOf(product);
    const shelf = productById.get(stockId) || product;
    // One of this line's units (a can, a carton, a unit) in its shelf's stock unit
    const perUnit = isDerivedChild(product) ? childQtyToParentQty(1, product, shelf) : 1;
    // For reading: single units for a pack (a carton holds 24), the product's own otherwise
    const showPerStock = isPackProduct(shelf) && !isDerivedChild(product) ? getPackSize(shelf) : 1 / perUnit;
    const showUnit = isPackProduct(shelf) && !isDerivedChild(product) ? "units" : "";
    const show = (stockQty) => round1(stockQty * showPerStock);

    const stock = Math.max(0, Number(shelf.quantity) || 0);
    const coming = onOrder.get(stockId) || 0;
    const sold = sales.get(stockId) || { d7: 0, d30: 0, d90: 0, lyAhead: 0, lyBefore: 0, first: null, last: null };
    const ageDays = Math.max(1, (now - new Date(shelf.createdAt || sold.first || now)) / DAY);
    const window30 = Math.min(30, Math.max(7, ageDays));
    const window7 = Math.min(7, window30);
    let rate = 0.65 * (sold.d30 / window30) + 0.35 * (sold.d7 / window7);
    const longLifeProduct = longLife.has(String(shelf.category || "")) || longLife.has(String(shelf.category || "").trim().toLowerCase());
    const deadDays = longLifeProduct ? LONG_LIFE_DEAD_STOCK_DAYS : DEAD_STOCK_DAYS;
    const sinceSale = sold.last ? (now - new Date(sold.last)) / DAY : Infinity;
    // Slow but alive: read over 90 days rather than miss it
    if (rate <= EPSILON && sinceSale <= deadDays) rate = sold.d90 / Math.min(90, Math.max(30, ageDays));
    const history = orderHistoryFor(records.orders, productId, supplySize);

    // The season from last year's same weeks, where a year of sales exists
    const hasLastYear = sold.first && new Date(sold.first) <= new Date(lyBefore.getTime() + 7 * DAY) && sold.lyBefore > 0;
    let seasonFactor = 1;
    let seasonSource = null;
    if (hasLastYear) {
      seasonFactor = clampSeason((sold.lyAhead / horizon) / (sold.lyBefore / 30));
      seasonSource = "last-year";
    }

    const shelfLife = median(shelfLifeSamples.get(stockId) || []);
    const line = {
      ...base,
      supplyPackSize: supplySize,
      supplyPackLabel: supplyLabel,
      stockId,
      unitLabel: showUnit,
      stock: show(stock),
      onOrder: show(coming),
      perDay: round1(rate * showPerStock),
      soldLast30: show(sold.d30),
      lastSoldAt: sold.last || null,
      daysOfStock: rate > EPSILON ? Math.floor((stock + coming) / rate) : null,
      shelfLifeDays: shelfLife === null ? null : Math.round(shelfLife),
      history,
      seasonFactor,
      seasonSource,
      // Kept for working the line out again once the AI has given a season
      calc: { rate, stock, coming, perUnit, supplySize, minStock: Number(shelf.minStock) || 0, maxStock: Number(shelf.maxStock) || 0, shelfLife, deadDays, sinceSale, ageDays, hasStockShared: coveredStock.has(stockId) },
    };

    if (coveredStock.has(stockId)) {
      line.reason = `Shares its stock with ${coveredStock.get(stockId)}, which is ordered on its own line.`;
      line.flags.push("shared");
      line.calc.skip = true;
    } else {
      coveredStock.set(stockId, line.name);
    }
    lines.push(line);
  }

  return { vendor, cover, lead: records.lead, cycleDays: records.cycleDays, lastOrderedAt: records.lastOrderedAt, horizon, now, lines };
}

/** The quantity for one line, given its season factor. */
function workOutLine(line, lead, cover) {
  const c = line.calc;
  if (!c || c.skip) return line;
  const flags = line.flags.filter((flag) => flag !== "dead" && flag !== "usual" && flag !== "enough" && flag !== "short-life");
  const reasons = [];
  const unit = line.unitLabel ? ` ${line.unitLabel}` : "";
  let need = 0;

  if (c.rate <= EPSILON) {
    if (c.stock > 0 && c.sinceSale > c.deadDays) {
      reasons.push(`No sale in ${Number.isFinite(c.sinceSale) ? Math.floor(c.sinceSale) : "over " + c.deadDays} days with ${line.stock}${unit} on the shelf: not ordered (dead stock).`);
      flags.push("dead");
    } else if (line.history) {
      // Out of stock or new, with nothing selling to go by: what is usually ordered
      need = line.history.usualPacks * c.supplySize * c.perUnit - c.stock - c.coming;
      reasons.push(c.ageDays < 30 ? "New, with little selling to go by: your usual order." : "Out of stock with no recent sales to go by: your usual order.");
      flags.push("usual");
    } else {
      reasons.push("No sales and no past orders to go by: enter a quantity if you want it.");
      flags.push("no-data");
    }
  } else {
    // Enough to last until it arrives, then the cover, with a few days' safety; a short-lived
    // product only for as long as it keeps
    let coverDays = cover;
    if (c.shelfLife !== null && c.shelfLife < lead + cover) {
      coverDays = Math.max(1, Math.floor(c.shelfLife * 0.8) - lead);
      flags.push("short-life");
    }
    let target = c.rate * line.seasonFactor * (lead + coverDays + SAFETY_DAYS);
    target = Math.max(target, c.minStock);
    if (c.maxStock > 0) target = Math.min(target, c.maxStock);
    need = target - c.stock - c.coming;

    reasons.push(`Sells about ${line.perDay}${unit} a day`);
    reasons.push(`${line.stock}${unit} in stock`);
    if (c.coming > 0) reasons.push(`${line.onOrder}${unit} already on order`);
    if (line.seasonFactor !== 1) {
      const pct = Math.round((line.seasonFactor - 1) * 100);
      const by = line.seasonSource === "last-year" ? "as the same weeks last year" : "season (AI)";
      reasons.push(`${pct > 0 ? "+" : ""}${pct}% ${by}${line.seasonReason ? `: ${line.seasonReason}` : ""}`);
    }
    if (flags.includes("short-life")) reasons.push(`keeps about ${line.shelfLifeDays} days, so ordered to last ${plural(coverDays, "day")} after delivery`);
    if (need <= 0 && line.daysOfStock !== null) {
      reasons.push(`enough for about ${line.daysOfStock} days`);
      flags.push("enough");
    }
  }

  const packs = need > EPSILON ? Math.ceil(need / (c.perUnit * c.supplySize) - EPSILON) : 0;
  if (line.history) reasons.push(`last ordered ${line.history.lastPacks} on ${dayKey(line.history.lastAt)}`);
  return { ...line, packs, cost: Math.round(packs * line.price), flags, reason: reasons.join(" · ") };
}

const SEASON_PROMPT = `You help a Nigerian retail shop order stock from a vendor. The quantities are already worked out from
each product's sales over the last 30 days. Your job is only the season: for each product listed, say whether
demand in the weeks the order must cover is likely to differ from the last 30 days, because of the time of year in
Nigeria (Christmas and New Year, Easter, Ramadan and Eid, back to school in January and September, the rainy
season, harmattan, public holidays, end-of-month salary days).

For each product give "factor": 1 when there is no seasonal reason to expect a change; otherwise a number between
0.5 and 2 (1.3 means about 30% more). Give a short "reason" (under 12 words) for any factor other than 1.
Also give "season": a few words naming the period (e.g. "Christmas and New Year"), and "summary": two short
sentences for the person ordering about this order and the season.

Respond with JSON only: {"season": "...", "summary": "...", "products": [{"i": 0, "factor": 1, "reason": ""}]}

${SHOP_RULES_FOR_AI}

ORDER:
`;

/**
 * The suggested order for a vendor. `useAI: false` leaves the season to last year's sales only.
 */
export async function buildVendorOrderSuggestion(vendorId, { coverDays, useAI = true, now = new Date(), marketVendor = null } = {}) {
  const base = await buildVendorOrderBase(vendorId, { coverDays, now, marketVendor });
  if (!base) return null;
  const { lead, cover } = base;
  let lines = base.lines;

  // Ask the AI for the season of the products with no year of sales to read it from
  const ask = lines
    .map((line, index) => ({ line, index }))
    .filter(({ line }) => line.calc && !line.calc.skip && line.seasonSource === null && line.calc.rate > EPSILON);
  let ai = { used: false, season: "", summary: "", error: "" };
  if (useAI && ask.length > 0) {
    const arrival = new Date(base.now.getTime() + lead.days * DAY);
    const until = new Date(arrival.getTime() + cover * DAY);
    const payload = {
      today: dayKey(base.now),
      orderArrives: dayKey(arrival),
      mustLastUntil: dayKey(until),
      vendor: base.vendor.companyName,
      products: ask.map(({ line, index }) => ({ i: index, name: line.name, sellsPerDay: line.perDay, unit: line.unitLabel || "units" })),
    };
    const result = await generateAIText(SEASON_PROMPT + JSON.stringify(payload, null, 2), { json: true });
    if (result.success && result.data && typeof result.data === "object") {
      ai = { used: true, season: String(result.data.season || "").slice(0, 80), summary: String(result.data.summary || "").slice(0, 400), error: "" };
      const wanted = new Set(ask.map(({ index }) => index));
      for (const item of Array.isArray(result.data.products) ? result.data.products : []) {
        const index = Number(item?.i);
        if (!wanted.has(index)) continue;
        const factor = clampSeason(item.factor);
        if (Math.abs(factor - 1) < 0.01) continue;
        lines[index] = { ...lines[index], seasonFactor: Math.round(factor * 100) / 100, seasonSource: "ai", seasonReason: String(item.reason || "").slice(0, 100) };
      }
    } else {
      ai = { used: false, season: "", summary: "", error: result.error || "The AI did not answer" };
    }
  }

  lines = lines.map((line) => workOutLine(line, lead.days, cover));
  const total = lines.reduce((sum, line) => sum + line.cost, 0);
  const ordering = lines.filter((line) => line.packs > 0);
  const summary = ai.summary || (ordering.length
    ? `${plural(ordering.length, "product")} to order from ${base.vendor.companyName}, about ₦${total.toLocaleString("en-NG")}, to last ${cover} days after a ${lead.days}-day delivery.`
    : `Nothing from ${base.vendor.companyName} needs ordering now at the current rate of sale.`);

  return {
    vendorId: String(base.vendor._id),
    vendorName: base.vendor.companyName,
    generatedAt: base.now,
    coverDays: cover,
    leadDays: lead.days,
    leadFromRecords: lead.fromRecords,
    leadSamples: lead.samples,
    cycleDays: base.cycleDays,
    lastOrderedAt: base.lastOrderedAt,
    safetyDays: SAFETY_DAYS,
    total,
    summary,
    season: ai.season,
    aiUsed: ai.used,
    aiError: ai.error,
    lines: lines.map(({ calc, stockId, ...line }) => line),
  };
}
