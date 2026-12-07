import mongoose, { Schema, models } from "mongoose";

const PurchaseOrderProductSchema = new Schema({
  productId: { type: Schema.Types.ObjectId, ref: "Product" },
  name: { type: String, required: true },
  // Counted in whatever the vendor sells by: packs when there is a supply pack size,
  // otherwise the product's own stock unit. `price` matches it.
  quantity: { type: Number, default: 0 },
  price: { type: Number, default: 0 },
  total: { type: Number, default: 0 },
  // Units of stock in one ordered pack; 1 when ordered in the product's own unit.
  supplyPackSize: { type: Number, default: 1 },
  supplyPackLabel: { type: String },
  // As ordered, kept when the line is rewritten from what was received (lib/receivedOrderLines.js)
  orderedQuantity: { type: Number },
  orderedTotal: { type: Number },
});

const PurchaseOrderSchema = new Schema(
  {
    orderRef: {
      type: String,
      unique: true,
      required: true,
      index: true,
    },
    date: {
      type: Date,
      required: true,
      default: Date.now,
    },
    vendor: {
      type: Schema.Types.ObjectId,
      ref: "Vendor",
      required: true,
    },
    vendorName: {
      type: String,
      required: true,
    },
    contact: {
      type: String,
    },
    location: {
      type: String,
    },
    locationId: {
      type: Schema.Types.ObjectId,
    },
    reason: {
      type: String,
      default: "Restock",
    },
    products: [PurchaseOrderProductSchema],
    grandTotal: {
      type: Number,
      required: true,
      default: 0,
    },
    // The total as ordered, when what was received came to something else: grandTotal is then what
    // was received, which is what is paid for
    orderedTotal: { type: Number },
    staff: {
      type: Schema.Types.ObjectId,
      ref: "Staff",
    },
    staffName: {
      type: String,
    },

    // Payment tracking
    paymentMade: {
      type: Number,
      default: 0,
    },
    // What the store still owes the vendor. Signed: negative means the vendor is
    // holding more than the order came to.
    balance: {
      type: Number,
      default: 0,
    },
    // What the vendor owes the store — an overpayment, or money paid up front for
    // goods that have not arrived. See lib/orderPayments.js.
    vendorCredit: {
      type: Number,
      default: 0,
    },
    status: {
      type: String,
      enum: ["Not Paid", "Partly Paid", "Paid", "Credit"],
      default: "Not Paid",
    },
    paymentDate: {
      type: String,
    },
    payBeforeSupply: {
      type: Boolean,
      default: false,
    },

    // Receiving
    receivedStatus: {
      type: String,
      enum: ["Pending", "Partially Received", "Received"],
      default: "Pending",
    },
    receivedAt: {
      type: Date,
    },
    stockMovementId: {
      type: Schema.Types.ObjectId,
      ref: "StockMovement",
    },
    // The stock order this came from, when it was raised by receiving one.
    stockOrderId: {
      type: Schema.Types.ObjectId,
      ref: "StockOrder",
    },
    // Where a seeded record came from, so importing the same file twice is safe.
    sourceApp: { type: String },
    sourceId: { type: String, index: true },
    notes: {
      type: String,
    },
  },
  { timestamps: true }
);

PurchaseOrderSchema.index({ createdAt: -1 });
PurchaseOrderSchema.index({ vendor: 1 });
PurchaseOrderSchema.index({ status: 1 });
PurchaseOrderSchema.index({ receivedStatus: 1 });

export default models.PurchaseOrder || mongoose.model("PurchaseOrder", PurchaseOrderSchema);
