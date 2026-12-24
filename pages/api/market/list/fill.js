/**
 * API: /api/market/list/fill
 *
 * POST { vendorId?, marketId?, coverDays? } — fills the next list from what sells: one vendor, one
 * market's vendors, or all of them (lib/market.js, fillFromSales). Runs only when asked for: one
 * sales lookup over the products involved, and no AI.
 */
import { fillFromSales } from "@/lib/market";
import { marketRoute, sendError } from "@/lib/marketApi";

export default async function handler(req, res) {
  if (!(await marketRoute(req, res))) return;
  if (req.method !== "POST") return res.status(405).json({ error: "Method not allowed" });
  try {
    const { vendorId, marketId, coverDays } = req.body || {};
    const result = await fillFromSales({ vendorId: vendorId || null, marketId: marketId || null, coverDays });
    return res.status(200).json({ success: true, ...result });
  } catch (error) {
    return sendError(res, error);
  }
}
