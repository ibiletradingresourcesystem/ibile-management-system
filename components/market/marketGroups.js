/**
 * Market list items in walking order: market, then section (in the order set up), then vendor —
 * and at the end of each market, products still waiting for a vendor and things not in the system.
 */
const byName = (a, b) => String(a.name || "").localeCompare(String(b.name || ""));

export function groupMarketItems(items = [], markets = []) {
  const marketOrder = new Map(markets.map((market, index) => [String(market._id), index]));
  const blocks = new Map();

  const blockFor = (item) => {
    const key = item.market || "none";
    if (!blocks.has(key)) {
      blocks.set(key, {
        key,
        name: item.marketName || (item.market ? "Market" : "Any market"),
        order: item.market ? marketOrder.get(String(item.market)) ?? 999 : 1000,
        sections: new Map(),
        noVendor: [],
        others: [],
      });
    }
    return blocks.get(key);
  };

  for (const item of items) {
    const block = blockFor(item);
    if (!item.product) {
      block.others.push(item);
    } else if (!item.vendor) {
      block.noVendor.push(item);
    } else {
      const sectionKey = item.section || "none";
      if (!block.sections.has(sectionKey)) {
        block.sections.set(sectionKey, {
          key: sectionKey,
          name: item.sectionName || "No section",
          order: item.section ? item.sectionOrder ?? 999 : 1000,
          vendors: new Map(),
        });
      }
      const section = block.sections.get(sectionKey);
      if (!section.vendors.has(item.vendor)) section.vendors.set(item.vendor, { key: item.vendor, name: item.vendorName || "Vendor", items: [] });
      section.vendors.get(item.vendor).items.push(item);
    }
  }

  return [...blocks.values()]
    .sort((a, b) => a.order - b.order || a.name.localeCompare(b.name))
    .map((block) => ({
      ...block,
      sections: [...block.sections.values()]
        .sort((a, b) => a.order - b.order || a.name.localeCompare(b.name))
        .map((section) => ({
          ...section,
          vendors: [...section.vendors.values()].sort(byName).map((vendor) => ({ ...vendor, items: vendor.items.sort(byName) })),
        })),
      noVendor: block.noVendor.sort(byName),
      others: block.others.sort(byName),
    }));
}

/** The stop for items with no vendor. */
export const NO_VENDOR = "none";

/**
 * The vendors to go through one by one, in walking order, each with its items; items with no vendor
 * come last. `vendors` are given a stop even with nothing on the list yet.
 */
export function vendorStops(items = [], markets = [], vendors = []) {
  const stops = new Map();
  const add = (key, name, marketId, sectionId) => {
    const marketIndex = markets.findIndex((market) => String(market._id) === String(marketId));
    const section = (markets[marketIndex]?.sections || []).find((entry) => String(entry._id) === String(sectionId));
    stops.set(key, {
      key,
      name,
      sectionName: section?.name || "",
      order: [marketIndex < 0 ? 999 : marketIndex, section ? Number(section.order || 0) : 1000],
      items: [],
    });
  };
  for (const vendor of vendors) {
    if (vendor.isActive !== false) add(String(vendor._id), vendor.name, vendor.market, vendor.section);
  }
  const loose = [];
  for (const item of items) {
    if (!item.vendor) {
      loose.push(item);
      continue;
    }
    if (!stops.has(item.vendor)) add(item.vendor, item.vendorName || "Vendor", item.market, item.section);
    stops.get(item.vendor).items.push(item);
  }
  const sorted = [...stops.values()].sort((a, b) => a.order[0] - b.order[0] || a.order[1] - b.order[1] || byName(a, b));
  if (loose.length) sorted.push({ key: NO_VENDOR, name: "No vendor yet", sectionName: "", order: [9999, 0], items: loose });
  return sorted;
}

/** What one of the quantity is: "Pack of 12", "basket", "of 12" where the unit has no name, or "". */
export function unitLabel(item) {
  const size = Number(item.unitSize) || 1;
  return [item.unit, size > 1 ? `of ${parseFloat(size.toFixed(2))}` : ""].filter(Boolean).join(" ");
}

/** "2 basket", "1", "1.5 kg", "1 Pack of 12", "1 × 12" */
export function quantityLabel(item) {
  const text = String(parseFloat(Number(item.quantity || 0).toFixed(2)));
  const unit = unitLabel(item);
  if (!item.unit && unit) return `${text} × ${unit.slice(3)}`;
  return unit ? `${text} ${unit}` : text;
}

/** Market vendors that list this product first, then everyone else in the same market, then the rest. */
export function vendorChoices(item, vendors = []) {
  const active = vendors.filter((vendor) => vendor.isActive !== false);
  const sells = (vendor) => (vendor.products || []).some((line) => String(line.product) === String(item.product));
  const listing = item.product ? active.filter(sells).sort(byName) : [];
  const listed = new Set(listing.map((vendor) => String(vendor._id)));
  const rest = active.filter((vendor) => !listed.has(String(vendor._id))).sort((a, b) => {
    const sameA = item.market && String(a.market) === String(item.market) ? 0 : 1;
    const sameB = item.market && String(b.market) === String(item.market) ? 0 : 1;
    return sameA - sameB || byName(a, b);
  });
  return { listing, rest };
}

/** Is this vendor the product's favourite (the one it goes to by itself)? */
export function isFavourite(vendor, productId) {
  return Boolean((vendor?.products || []).find((line) => String(line.product) === String(productId))?.favourite);
}
