/**
 * Sending a stock order to its vendor.
 *
 * GET  ?id=…                   → { message, whatsappUrl, phone, email, … }: the order written out
 *                                for the vendor, and a WhatsApp link to the rep's number
 * POST { id, via: "email" }     → emails it to the vendor's address, and marks it sent
 * POST { id, via: "whatsapp" }  → marks it sent (the page opens WhatsApp itself)
 *
 * An order can be sent again (after an edit, say); the last time it went is what is shown.
 */
import mongoose from "mongoose";
import { mongooseConnect } from "@/lib/mongodb";
import { authMiddleware, isStaff } from "@/lib/auth-middleware";
import StockOrder from "@/models/StockOrder";
import Vendor from "@/models/Vendor";
import Store from "@/models/Store";
import { createMailTransport, getMailFromAddress } from "@/lib/mail";

const money = (value) => `₦${Math.round(Number(value) || 0).toLocaleString("en-NG")}`;
const escapeHtml = (text) => String(text ?? "").replace(/[&<>"']/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[ch]));

/**
 * A Nigerian number as WhatsApp wants it: digits with the country code (0803… → 234803…).
 * Empty when there is no usable number, and WhatsApp then asks who to send to.
 */
export function whatsappNumber(phone) {
  const digits = String(phone || "").replace(/\D/g, "");
  if (!digits) return "";
  if (digits.startsWith("234")) return digits;
  if (digits.length === 11 && digits.startsWith("0")) return `234${digits.slice(1)}`;
  if (digits.length === 10 && /^[789]/.test(digits)) return `234${digits}`;
  return digits.length >= 10 ? digits : "";
}

/** How much of a line is ordered, the way the vendor sells it: "5 cartons of 24", or "12". */
function quantityText(line) {
  const quantity = Number(line.quantity) || 0;
  const size = Number(line.supplyPackSize) > 1 ? Number(line.supplyPackSize) : 1;
  if (size <= 1) return String(quantity);
  const label = String(line.supplyPackLabel || "pack").trim().toLowerCase();
  return `${quantity} ${label}${quantity === 1 ? "" : "s"} of ${size}`;
}

async function describe(order) {
  const [vendor, store] = await Promise.all([
    order.vendor ? Vendor.findById(order.vendor).select("companyName vendorRep repPhone email").lean() : null,
    Store.findOne({}).select("storeName storePhone").lean(),
  ]);
  const lines = (order.products || []).filter((line) => String(line.name || "").trim() && Number(line.quantity) > 0);
  const shopName = store?.storeName || "our shop";
  const reference = order.orderRef || `SO-${String(order._id).slice(-6).toUpperCase()}`;
  const dated = new Date(order.date || order.createdAt || Date.now()).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "Africa/Lagos" });
  const greeting = vendor?.vendorRep ? `Hello ${vendor.vendorRep},` : "Hello,";

  const message = [
    greeting,
    `${shopName} would like to order the following (order ${reference}, ${dated}):`,
    "",
    ...lines.map((line) => `• ${line.name}: ${quantityText(line)}`),
    "",
    `Total at our agreed prices: ${money(order.grandTotal)}`,
    store?.storePhone ? `Please confirm on ${store.storePhone}. Thank you.` : "Please confirm when you can supply. Thank you.",
  ].join("\n");

  const html = `
    <div style="font-family: Arial, sans-serif; color: #111827; max-width: 640px;">
      <p>${escapeHtml(greeting)}</p>
      <p>${escapeHtml(shopName)} would like to order the following (order <strong>${escapeHtml(reference)}</strong>, ${escapeHtml(dated)}):</p>
      <table style="width: 100%; border-collapse: collapse; font-size: 14px;">
        <thead><tr>
          <th style="text-align:left;padding:8px;border-bottom:2px solid #e5e7eb;">Product</th>
          <th style="text-align:right;padding:8px;border-bottom:2px solid #e5e7eb;">Quantity</th>
          <th style="text-align:right;padding:8px;border-bottom:2px solid #e5e7eb;">Price</th>
          <th style="text-align:right;padding:8px;border-bottom:2px solid #e5e7eb;">Total</th>
        </tr></thead>
        <tbody>
          ${lines.map((line) => `<tr>
            <td style="padding:8px;border-bottom:1px solid #f3f4f6;">${escapeHtml(line.name)}</td>
            <td style="padding:8px;border-bottom:1px solid #f3f4f6;text-align:right;">${escapeHtml(quantityText(line))}</td>
            <td style="padding:8px;border-bottom:1px solid #f3f4f6;text-align:right;">${money(line.price)}</td>
            <td style="padding:8px;border-bottom:1px solid #f3f4f6;text-align:right;">${money(line.total || Number(line.quantity) * Number(line.price))}</td>
          </tr>`).join("")}
        </tbody>
      </table>
      <p style="text-align:right;font-weight:bold;">Total: ${money(order.grandTotal)}</p>
      <p>${escapeHtml(store?.storePhone ? `Please confirm on ${store.storePhone}. Thank you.` : "Please confirm when you can supply. Thank you.")}</p>
    </div>`;

  const phone = whatsappNumber(vendor?.repPhone || order.contact);
  return {
    vendorName: vendor?.companyName || order.supplier || "",
    shopName,
    reference,
    lineCount: lines.length,
    message,
    html,
    phone,
    email: String(vendor?.email || "").trim(),
    whatsappUrl: `https://wa.me/${phone}?text=${encodeURIComponent(message)}`,
  };
}

export default async function handler(req, res) {
  const authError = authMiddleware(req, res);
  if (authError) return authError;
  if (!isStaff(req)) return res.status(403).json({ success: false, error: "Insufficient permissions" });

  const id = String(req.query.id || req.body?.id || "");
  if (!mongoose.isValidObjectId(id)) return res.status(400).json({ success: false, error: "An order is required" });

  try {
    await mongooseConnect();
    const order = await StockOrder.findById(id).lean();
    if (!order) return res.status(404).json({ success: false, error: "Order not found" });
    const details = await describe(order);

    if (req.method === "GET") {
      const { html, ...rest } = details;
      return res.status(200).json({ success: true, ...rest, sentToVendorAt: order.sentToVendorAt || null, sentVia: order.sentVia || [] });
    }

    if (req.method !== "POST") {
      res.setHeader("Allow", ["GET", "POST"]);
      return res.status(405).json({ success: false, error: "Method not allowed" });
    }

    const via = req.body?.via === "email" ? "email" : req.body?.via === "whatsapp" ? "whatsapp" : "";
    if (!via) return res.status(400).json({ success: false, error: 'Send by "whatsapp" or "email"' });
    if (details.lineCount === 0) return res.status(400).json({ success: false, error: "This order has nothing to order on it yet" });

    if (via === "email") {
      if (!details.email) return res.status(400).json({ success: false, error: "This vendor has no email address. Add one on the vendor, or send by WhatsApp." });
      const transporter = createMailTransport();
      if (!transporter) {
        return res.status(500).json({ success: false, error: "Email is not set up on the server. Send by WhatsApp instead." });
      }
      await transporter.sendMail({
        from: getMailFromAddress(details.shopName),
        to: details.email,
        subject: `Order ${details.reference} from ${details.shopName}`,
        text: details.message,
        html: details.html,
      });
    }

    const sentToVendorAt = new Date();
    await StockOrder.updateOne(
      { _id: id },
      { $set: { sentToVendorAt, sentBy: req.user?.name || "" }, $addToSet: { sentVia: via } }
    );
    return res.status(200).json({
      success: true,
      via,
      sentToVendorAt,
      message: via === "email" ? `Emailed to ${details.email}` : "Marked as sent by WhatsApp",
    });
  } catch (error) {
    console.error("Send stock order failed:", error);
    return res.status(500).json({ success: false, error: error.message || "Could not send the order" });
  }
}
