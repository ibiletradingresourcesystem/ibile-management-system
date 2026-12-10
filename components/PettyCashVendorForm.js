import { useState, useEffect } from "react";
import { X } from "lucide-react";
import { blockEnterSubmit, productForEnter } from "@/lib/scanEntry";

export default function PettyCashVendorForm({ onSubmit, editingVendor, onCancel }) {
  const [form, setForm] = useState(
    editingVendor || {
      companyName: "",
      vendorRep: "",
      repPhone: "",
      email: "",
      address: "",
      mainProduct: "",
      businessCategory: "",
      bankName: "",
      accountName: "",
      accountNumber: "",
      products: [],
    }
  );
  const [submitting, setSubmitting] = useState(false);
  const [productSearch, setProductSearch] = useState("");
  const [productResults, setProductResults] = useState([]);
  const [allProducts, setAllProducts] = useState([]);
  const [loadingProducts, setLoadingProducts] = useState(false);

  useEffect(() => {
    fetch("/api/products?listAll=true")
      .then((r) => r.json())
      .then((data) => {
        const list = Array.isArray(data) ? data : data.data || [];
        setAllProducts(list);
      })
      .catch(() => {});
  }, []);

  const handleChange = (e) => {
    const { name, value } = e.target;
    setForm((prev) => ({ ...prev, [name]: value }));
  };

  const handleProductChange = (index, field, value) => {
    setForm((prev) => {
      const products = [...prev.products];
      products[index] = { ...products[index], [field]: value };
      return { ...prev, products };
    });
  };

  // The saved field is `product`; `productId` is sent too so older screens keep working.
  const linkedId = (row) => String(row?.product?._id || row?.product || row?.productId || "");

  const addProduct = (product) => {
    const already = form.products.some((p) => linkedId(p) === String(product._id));
    if (already) return;
    setForm((prev) => ({
      ...prev,
      products: [
        ...prev.products,
        {
          product: product._id,
          productId: product._id,
          productName: product.name,
          price: product.costPrice || product.salePriceIncTax || 0,
        },
      ],
    }));
    setProductSearch("");
    setProductResults([]);
  };

  useEffect(() => {
    const q = productSearch.trim().toLowerCase();
    if (q.length < 2) { setProductResults([]); return; }
    const existingIds = new Set(form.products.map((p) => linkedId(p)));
    const matches = allProducts
      .filter((p) => !existingIds.has(p._id) && (p.name?.toLowerCase().includes(q) || p.barcode?.toLowerCase().includes(q)))
      .slice(0, 8);
    setProductResults(matches);
  }, [productSearch, allProducts, form.products]);

  const removeProduct = (index) => {
    setForm((prev) => ({
      ...prev,
      products: prev.products.filter((_, i) => i !== index),
    }));
  };

  const handleSubmit = async (e) => {
    e.preventDefault();
    if (!form.companyName?.trim()) return alert("Company name is required.");
    setSubmitting(true);
    try {
      await onSubmit({ ...form, vendorType: "petty-cash" });
      if (!editingVendor) {
        setForm({
          companyName: "",
          vendorRep: "",
          repPhone: "",
          email: "",
          address: "",
          mainProduct: "",
          businessCategory: "",
          bankName: "",
          accountName: "",
          accountNumber: "",
          products: [],
        });
      }
    } finally {
      setSubmitting(false);
    }
  };

  const handleCancel = () => {
    // Reset form and call onCancel which should delete/navigate
    if (onCancel) onCancel();
  };

  return (
    // A scanner's Enter fills a box, it does not save the vendor: the Save button does
    <form onSubmit={handleSubmit} onKeyDown={blockEnterSubmit} className="bg-white rounded-xl border p-5 space-y-4">
      <h3 className="font-bold text-base">
        {editingVendor ? "Edit Vendor" : "Add Petty Cash Vendor"}
      </h3>

      <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
        <div>
          <label className="text-xs font-medium text-gray-600">Company Name *</label>
          <input
            name="companyName"
            value={form.companyName}
            onChange={handleChange}
            required
            className="w-full border rounded px-3 py-2 text-sm mt-1"
          />
        </div>
        <div>
          <label className="text-xs font-medium text-gray-600">Representative</label>
          <input
            name="vendorRep"
            value={form.vendorRep}
            onChange={handleChange}
            className="w-full border rounded px-3 py-2 text-sm mt-1"
          />
        </div>
        <div>
          <label className="text-xs font-medium text-gray-600">Phone</label>
          <input
            name="repPhone"
            value={form.repPhone}
            onChange={handleChange}
            className="w-full border rounded px-3 py-2 text-sm mt-1"
          />
        </div>
        <div>
          <label className="text-xs font-medium text-gray-600">Email</label>
          <input
            name="email"
            type="email"
            value={form.email}
            onChange={handleChange}
            className="w-full border rounded px-3 py-2 text-sm mt-1"
          />
        </div>
        <div>
          <label className="text-xs font-medium text-gray-600">Main Product/Service</label>
          <input
            name="mainProduct"
            value={form.mainProduct}
            onChange={handleChange}
            className="w-full border rounded px-3 py-2 text-sm mt-1"
          />
        </div>
        <div>
          <label className="text-xs font-medium text-gray-600">Business Category</label>
          <input
            name="businessCategory"
            value={form.businessCategory}
            onChange={handleChange}
            className="w-full border rounded px-3 py-2 text-sm mt-1"
          />
        </div>
        <div>
          <label className="text-xs font-medium text-gray-600">Address</label>
          <input
            name="address"
            value={form.address}
            onChange={handleChange}
            className="w-full border rounded px-3 py-2 text-sm mt-1"
          />
        </div>
      </div>

      {/* Bank Details */}
      <div className="border-t pt-3">
        <p className="text-xs font-semibold text-gray-500 mb-2">BANK DETAILS</p>
        <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
          <div>
            <label className="text-xs font-medium text-gray-600">Bank Name</label>
            <input
              name="bankName"
              value={form.bankName}
              onChange={handleChange}
              className="w-full border rounded px-3 py-2 text-sm mt-1"
            />
          </div>
          <div>
            <label className="text-xs font-medium text-gray-600">Account Name</label>
            <input
              name="accountName"
              value={form.accountName}
              onChange={handleChange}
              className="w-full border rounded px-3 py-2 text-sm mt-1"
            />
          </div>
          <div>
            <label className="text-xs font-medium text-gray-600">Account Number</label>
            <input
              name="accountNumber"
              value={form.accountNumber}
              onChange={handleChange}
              className="w-full border rounded px-3 py-2 text-sm mt-1"
            />
          </div>
        </div>
      </div>

      {/* Products */}
      <div className="border-t pt-3">
        <div className="flex items-center justify-between mb-3">
          <p className="text-xs font-semibold text-gray-500">PRODUCTS / SERVICES</p>
        </div>
        {/* Product Search */}
        <div className="relative mb-3">
          <input
            type="text"
            value={productSearch}
            onChange={(e) => setProductSearch(e.target.value)}
            onKeyDown={(e) => {
              if (e.key !== "Enter") return;
              // A scanned barcode adds its product, as a click on it would
              e.preventDefault();
              const existing = new Set(form.products.map((p) => linkedId(p)));
              const match = productForEnter(e.currentTarget.value, productResults, allProducts.filter((p) => !existing.has(String(p._id))));
              if (match) addProduct(match);
            }}
            placeholder="Search or scan products to add..."
            className="w-full border rounded px-3 py-2 text-sm"
          />
          {productResults.length > 0 && (
            <ul className="absolute top-full left-0 right-0 z-20 bg-white border border-gray-200 rounded-lg shadow-lg max-h-48 overflow-y-auto mt-1">
              {productResults.map((p) => (
                <li
                  key={p._id}
                  className="px-3 py-2 hover:bg-gray-50 cursor-pointer text-sm border-b border-gray-100 last:border-0 flex justify-between"
                  onClick={() => addProduct(p)}
                >
                  <span className="font-medium">{p.name}</span>
                  <span className="text-gray-500">₦{(p.costPrice || p.salePriceIncTax || 0).toLocaleString()}</span>
                </li>
              ))}
            </ul>
          )}
        </div>
        {form.products.length === 0 ? (
          <p className="text-xs text-gray-400 py-3 text-center italic">No products added yet</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b bg-gray-50">
                  <th className="text-left px-2 py-2 text-xs font-semibold text-gray-600">Product Name</th>
                  <th className="text-right px-2 py-2 text-xs font-semibold text-gray-600">Cost Price</th>
                  <th className="text-center px-2 py-2 text-xs font-semibold text-gray-600">Action</th>
                </tr>
              </thead>
              <tbody>
                {form.products.map((p, i) => (
                  <tr key={i} className="border-b hover:bg-gray-50">
                    <td className="px-2 py-2">
                      <span className="text-xs font-medium text-gray-800">{p.productName || "—"}</span>
                    </td>
                    <td className="px-2 py-2">
                      <input
                        type="number"
                        min="0"
                        step="0.01"
                        value={p.price || 0}
                        onChange={(e) => handleProductChange(i, "price", Number(e.target.value) || 0)}
                        placeholder="0"
                        className="w-full border rounded px-2 py-1.5 text-xs text-right"
                      />
                    </td>
                    <td className="px-2 py-2 text-center">
                      <button
                        type="button"
                        onClick={() => removeProduct(i)}
                        className="inline-flex items-center justify-center w-7 h-7 text-red-500 hover:bg-red-50 rounded-lg transition-colors"
                        title="Delete product"
                        aria-label="Delete product"
                      >
                        <X className="w-4 h-4" aria-hidden="true" />
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Actions */}
      <div className="flex gap-2 pt-2">
        {onCancel && (
          <button
            type="button"
            onClick={handleCancel}
            className="flex-1 border rounded py-2 text-sm font-medium hover:bg-gray-50 transition-colors"
          >
            Cancel
          </button>
        )}
        <button
          type="submit"
          disabled={submitting}
          className="flex-1 bg-blue-600 text-white rounded py-2 text-sm font-medium hover:bg-blue-700 disabled:opacity-50"
        >
          {submitting ? "Saving..." : editingVendor ? "Update Vendor" : "Add Vendor"}
        </button>
      </div>
    </form>
  );
}
