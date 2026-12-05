/**
 * POST { vendorId, coverDays } → { plan }: a suggested order for one vendor, every line with the
 * figures behind it (lib/vendorOrderPlan.js). It changes nothing: the page fills the order form
 * with it, to be edited and submitted as usual.
 *
 * One sales lookup for that vendor's products and one AI call (for the season) each time it is
 * asked for; nothing runs in the background. Who can order from vendors can ask (lib/apiAccess.js).
 */
import mongoose from "mongoose";
import { authMiddleware, isStaff } from "@/lib/auth-middleware";
import { buildVendorOrderSuggestion } from "@/lib/vendorOrderPlan";

export default async function handler(req, res) {
  const authError = authMiddleware(req, res);
  if (authError) return authError;
  if (!isStaff(req)) return res.status(403).json({ success: false, error: "Insufficient permissions" });
  if (req.method !== "POST") {
    res.setHeader("Allow", ["POST"]);
    return res.status(405).json({ success: false, error: "Method not allowed" });
  }

  const vendorId = String(req.body?.vendorId || "");
  if (!mongoose.isValidObjectId(vendorId)) return res.status(400).json({ success: false, error: "A vendor is required" });

  try {
    const plan = await buildVendorOrderSuggestion(vendorId, {
      coverDays: req.body?.coverDays,
      useAI: req.body?.useAI !== false,
    });
    if (!plan) return res.status(404).json({ success: false, error: "Vendor not found" });
    return res.status(200).json({ success: true, plan });
  } catch (error) {
    console.error("Vendor order suggestion failed:", error);
    return res.status(500).json({ success: false, error: error.message || "Could not work out an order" });
  }
}
