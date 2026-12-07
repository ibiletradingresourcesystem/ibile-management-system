import { mongooseConnect } from "@/lib/mongodb";
import mongoose from "mongoose";
import PurchaseOrder from "@/models/PurchaseOrder";
import StockMovement from "@/models/StockMovement";
import Product from "@/models/Product";
import { deriveChildQty } from "@/lib/syncPackQty";
import { childQtyToParentQty, isDerivedChild } from "@/lib/packUnits";
import { authMiddleware, isStaff, isBasicStaff } from "@/lib/auth-middleware";
import { isValidObjectId } from "mongoose";
import Store from "@/models/Store";
import StockOrder from "@/models/StockOrder";
import { derivePaymentState } from "@/lib/purchaseOrders";
import { sanitizeMultilineText, sanitizePlainText } from "@/lib/textSanitizers";
import { receivedOrderLines } from "@/lib/receivedOrderLines";

/**
 * The business location a payment belongs to when the order never named one. Money
 * leaves a store, and the credit it can leave behind is the store credit, so an
 * order with no location is stamped with the first active one.
 */
async function defaultBusinessLocation() {
  const store = await Store.findOne({}, { locations: 1 }).lean();
  const locations = store?.locations || [];
  const active = locations.find((location) => location.isActive !== false) || locations[0];
  return active?.name || "";
}

function generateTransRef() {
  const d = new Date();
  const pad = (n) => String(n).padStart(2, "0");
  const rand = Math.random().toString(36).substring(2, 6).toUpperCase();
  return `SM-${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${rand}`;
}

function normalizeMovementProducts(products = []) {
  return (Array.isArray(products) ? products : [])
    .map((product) => ({
      productId: product?.productId || product?.id || null,
      quantity: Number(product?.quantity) || 0,
      costPrice: Number(product?.costPrice ?? product?.price) || 0,
      expiryDate: product?.expiryDate ? new Date(product.expiryDate) : null,
      notes: sanitizePlainText(product?.notes),
      // The order line(s) a received line came from, so the order can be rewritten from the receipt
      poLineIds: (Array.isArray(product?.poLineIds) ? product.poLineIds : []).map(String).filter((lineId) => isValidObjectId(lineId)),
    }))
    .filter((product) => isValidObjectId(product.productId) && product.quantity > 0);
}

export default async function handler(req, res) {
  const authError = authMiddleware(req, res);
  if (authError) return authError;
  if (!isStaff(req)) {
    return res.status(403).json({ error: "Insufficient permissions" });
  }

  const { id } = req.query;
  if (!isValidObjectId(id)) {
    return res.status(400).json({ error: "Invalid order ID" });
  }

  await mongooseConnect();

  if (req.method === "GET") {
    try {
      const order = await PurchaseOrder.findById(id).populate("vendor", "companyName vendorRep repPhone bankName accountName accountNumber").lean();
      if (!order) return res.status(404).json({ error: "Order not found" });
      return res.status(200).json({ success: true, order });
    } catch (err) {
      return res.status(500).json({ error: err.message });
    }
  }

  if (req.method === "PUT") {
    try {
      const order = await PurchaseOrder.findById(id);
      if (!order) return res.status(404).json({ error: "Order not found" });

      const { action } = req.body;

      // Update payment
      if (action === "update-payment") {
        const { paymentMade, paymentDate, date } = req.body;
        if (date !== undefined) {
          const orderDate = new Date(date);
          if (!date || Number.isNaN(orderDate.getTime())) {
            return res.status(400).json({ error: "Enter a valid date" });
          }
          order.date = orderDate;
        }
        order.paymentMade = paymentMade !== undefined ? Number(paymentMade) : order.paymentMade;
        // Nothing paid means no pay date
        order.paymentDate = Number(order.paymentMade) > 0 ? paymentDate || order.paymentDate || new Date().toISOString() : "";
        Object.assign(order, derivePaymentState(order));
        // A payment belongs to the place that made it, so the credit it leaves can
        // be read per location rather than floating free of the business.
        if (!order.location) {
          order.location = await defaultBusinessLocation();
        }
        await order.save();

        return res.status(200).json({ success: true, order });
      }

      // Toggle payBeforeSupply (Pre-Pay / Outstanding)
      if (action === "toggle-type") {
        const { payBeforeSupply } = req.body;
        order.payBeforeSupply = Boolean(payBeforeSupply);
        Object.assign(order, derivePaymentState(order));
        await order.save();
        return res.status(200).json({ success: true, order });
      }

      // Confirm received → auto-create stock movement
      if (action === "confirm-received") {
        if (isBasicStaff(req)) {
          return res.status(403).json({ error: "Receiving stock is for a manager. Ask one to book this order in." });
        }
        if (order.receivedStatus === "Received") {
          return res.status(400).json({ error: "Order already received" });
        }

        const { toLocationId, staffId, notes, products: receivedProducts } = req.body;
        const requestedProducts = normalizeMovementProducts(receivedProducts);
        const sourceProducts =
          requestedProducts.length > 0
            ? requestedProducts
            : order.products
                .filter((product) => product.productId && product.quantity > 0)
                .map((product) => ({
                  productId: product.productId,
                  quantity: Number(product.quantity) || 0,
                  costPrice: Number(product.price) || 0,
                  expiryDate: null,
                  notes: `From PO: ${order.orderRef}`,
                }));

        // Create stock movement from this purchase order — resolve child products to parent.
        // A child's count is converted into packs of its parent: 12 singles of a 24-carton
        // is half a carton. It used to be added to the carton unconverted, as 12 cartons.
        const parentResolutions = new Map(); // childId -> { parentId, child, parent }
        if (sourceProducts.length > 0) {
          const productDocs = await Product.find({
            _id: { $in: sourceProducts.map((product) => product.productId) },
          }).select("_id isChildProduct parentProduct packType unitsPerChild").lean();

          const children = productDocs.filter(isDerivedChild);
          const parents = children.length
            ? await Product.find({ _id: { $in: children.map((child) => child.parentProduct) } })
                .select("_id qtyPerPack packType")
                .lean()
            : [];
          const parentById = new Map(parents.map((parent) => [String(parent._id), parent]));

          for (const child of children) {
            const parent = parentById.get(String(child.parentProduct));
            if (parent) {
              parentResolutions.set(String(child._id), { parentId: String(parent._id), child, parent });
            }
          }
        }

        // Build movement products, merging children into their parent entries
        const movementProductMap = new Map();
        for (const product of sourceProducts) {
          const resolution = parentResolutions.get(String(product.productId));
          const resolvedId = resolution ? resolution.parentId : String(product.productId);
          const quantity = resolution
            ? childQtyToParentQty(product.quantity, resolution.child, resolution.parent)
            : product.quantity;
          // A child's price is per child; carried onto the pack line it becomes per pack.
          const costPrice = resolution
            ? (Number(product.costPrice) || 0) * (product.quantity / (quantity || 1))
            : product.costPrice;

          // Same product, same expiry: one line. A different expiry is a separate batch.
          const lineKey = `${resolvedId}|${product.expiryDate ? new Date(product.expiryDate).toISOString() : ""}`;
          const lineValue = (Number(costPrice) || 0) * quantity;
          const existing = movementProductMap.get(lineKey);
          if (existing) {
            // Carry the value, not the first line's price, so two differently priced
            // lines merged into one still add up to what was actually received.
            existing.quantity += quantity;
            existing.value += lineValue;
            existing.costPrice = existing.quantity > 0 ? existing.value / existing.quantity : 0;
          } else {
            movementProductMap.set(lineKey, {
              productId: resolvedId,
              quantity,
              expiryDate: product.expiryDate,
              costPrice,
              value: lineValue,
              notes: product.notes || `From PO: ${order.orderRef}`,
            });
          }
        }
        const movementProducts = [...movementProductMap.values()].map(({ value, ...line }) => line);

        // What was received is what is paid for: the order's lines and total rewritten from the
        // receipt, the order as placed kept on each line
        let receipt = null;
        if (requestedProducts.length > 0) {
          const ids = [...new Set([
            ...order.products.map((line) => String(line.productId || "")),
            ...requestedProducts.map((line) => String(line.productId)),
          ])].filter((productId) => isValidObjectId(productId));
          const docs = await Product.find({ _id: { $in: ids } })
            .select("_id name isChildProduct parentProduct packType unitsPerChild qtyPerPack")
            .lean();
          const parentIds = docs.filter(isDerivedChild).map((doc) => doc.parentProduct);
          const parentDocs = parentIds.length
            ? await Product.find({ _id: { $in: parentIds } }).select("_id name packType qtyPerPack").lean()
            : [];
          const productMap = new Map([...docs, ...parentDocs].map((doc) => [String(doc._id), doc]));
          receipt = receivedOrderLines(order.products, requestedProducts, productMap);
        }

        if (movementProducts.length === 0) {
          return res.status(400).json({ error: "No valid products available to receive" });
        }

        const totalCostPrice = movementProducts.reduce(
          (sum, product) => sum + (product.costPrice || 0) * product.quantity,
          0
        );

        const movementNotes = [
          `Auto-generated from Purchase Order ${order.orderRef}`,
          sanitizeMultilineText(notes),
        ]
          .filter(Boolean)
          .join("\n");

        // Use a transaction to ensure movement + stock update are atomic
        const session = await mongoose.startSession();
        let stockMovement = null;

        try {
          await session.withTransaction(async () => {
            // 1. Create the stock movement
            const [created] = await StockMovement.create(
              [
                {
                  transRef: generateTransRef(),
                  fromLocationId: null,
                  vendorName: order.vendorName || "",
                  toLocationId: toLocationId || null,
                  staffId: staffId || req.user?.id || order.staff || null,
                  reason: "Restock",
                  status: "Received",
                  totalCostPrice,
                  dateSent: new Date(),
                  dateReceived: new Date(),
                  products: movementProducts,
                  notes: movementNotes,
                },
              ],
              { session }
            );
            stockMovement = created;

            // 2. Bulk update product quantities
            const bulkOps = movementProducts.map((item) => ({
              updateOne: {
                filter: { _id: item.productId },
                update: { $inc: { quantity: item.quantity } },
              },
            }));

            const bulkResult = await Product.bulkWrite(bulkOps, { session });

            // 3. Verify all products were updated
            const expectedUpdates = bulkOps.length;
            const actualUpdates = (bulkResult.modifiedCount || 0) + (bulkResult.matchedCount || 0);
            if (actualUpdates < expectedUpdates) {
              const failedCount = expectedUpdates - actualUpdates;
              throw new Error(
                `PO stock update verification failed: ${failedCount} of ${expectedUpdates} products were not updated. Rolling back.`
              );
            }

            // 4. Update the PO status within the same transaction
            if (receipt?.changed) {
              order.orderedTotal = order.orderedTotal ?? (Number(order.grandTotal) || receipt.orderedTotal);
              order.products = receipt.lines;
              order.grandTotal = receipt.total;
              order.notes = [order.notes, `Received ₦${receipt.total.toLocaleString("en-NG")} of the ₦${order.orderedTotal.toLocaleString("en-NG")} ordered: the order is what was received.`]
                .filter(Boolean)
                .join("\n");
            }
            order.stockMovementId = stockMovement._id;
            order.receivedStatus = "Received";
            order.receivedAt = new Date();
            Object.assign(order, derivePaymentState({ ...order.toObject(), receivedStatus: "Received" }));
            await order.save({ session });
          });
        } finally {
          await session.endSession();
        }

        // The stock order it came from is received now that its stock is in (not before)
        if (order.stockOrderId) {
          try {
            await StockOrder.updateOne(
              { _id: order.stockOrderId },
              { $set: { stage: "Received", receivedAt: new Date(), receivedBy: req.user?.id || null, purchaseOrderId: order._id } }
            );
          } catch (stockOrderErr) {
            console.warn(`⚠️ Could not mark stock order ${order.stockOrderId} received:`, stockOrderErr.message);
          }
        }

        // 5. Post-transaction: derive child quantities (safe outside transaction)
        for (const item of movementProducts) {
          try {
            await deriveChildQty(item.productId);
          } catch (deriveErr) {
            console.warn(`⚠️ deriveChildQty failed for ${item.productId}:`, deriveErr.message);
          }
        }

        return res.status(200).json({
          success: true,
          message: "Order received and stock updated",
          order,
          stockMovementId: stockMovement._id,
        });
      }

      // General update
      const allowedFields = ["notes", "payBeforeSupply", "status"];
      for (const field of allowedFields) {
        if (req.body[field] !== undefined) {
          order[field] = field === "notes" ? sanitizeMultilineText(req.body[field]) : req.body[field];
        }
      }
      if (req.body.payBeforeSupply !== undefined) {
        Object.assign(order, derivePaymentState(order));
      }
      await order.save();
      return res.status(200).json({ success: true, order });
    } catch (err) {
      console.error("PurchaseOrder update error:", err);
      return res.status(500).json({ error: err.message });
    }
  }

  if (req.method === "DELETE") {
    try {
      const order = await PurchaseOrder.findById(id);
      if (!order) return res.status(404).json({ error: "Order not found" });
      if (order.receivedStatus === "Received") {
        return res.status(400).json({ error: "Cannot delete a received order" });
      }
      await PurchaseOrder.deleteOne({ _id: id });
      // Raised by pressing Receive on a stock order whose stock was never booked: that order
      // goes back on order instead of staying hidden as received.
      if (order.stockOrderId) {
        await StockOrder.updateOne(
          { _id: order.stockOrderId, purchaseOrderId: order._id },
          { $set: { stage: "Submitted" }, $unset: { purchaseOrderId: "", receivingStartedAt: "", receivedAt: "", receivedBy: "" } }
        ).catch(() => {});
      }
      return res.status(200).json({ success: true, message: "Order deleted" });
    } catch (err) {
      return res.status(500).json({ error: err.message });
    }
  }

  return res.status(405).json({ error: "Method not allowed" });
}
