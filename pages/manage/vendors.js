"use client";
import { useEffect, useState, useRef, useMemo } from "react";
import Link from "next/link";
import { useRouter } from "next/router";
import Layout from "@/components/Layout";
import Loader from "@/components/Loader";
import StockOrderList from "@/components/StockOrderList";
import {
  getSupplyPackLabel,
  getSupplyPackSize,
  isCataloguePack,
  normalizeSupplyPackSize,
  orderLineToStock,
} from "@/lib/supplyPacks";
import useProgress from "@/lib/useProgress";
import { blockEnterSubmit, productForEnter } from "@/lib/scanEntry";
import { apiClient } from "@/lib/api-client";
import { showAlertDialog, showConfirmDialog } from "@/lib/dialogs";
import { formatCurrency } from "@/lib/format";
import { motion, AnimatePresence } from "framer-motion";
import {
  Search, Plus, Edit, Trash2, X, Phone, Mail, MapPin,
  ShoppingCart, Package, User, ChevronDown, Boxes, Sparkles,
} from "lucide-react";

/** "12 Nov" from a date. */
function shortDate(value) {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "" : date.toLocaleDateString("en-GB", { day: "numeric", month: "short" });
}

/** The colour a suggested line's note is shown in, by what it says about the product. */
function suggestionTone(flags = []) {
  if (flags.includes("dead") || flags.includes("no-data") || flags.includes("shared")) return "text-gray-500";
  if (flags.includes("short-life")) return "text-amber-700";
  if (flags.includes("usual")) return "text-blue-700";
  return "text-violet-700";
}

function getToday() {
  const d = new Date();
  return d.toISOString().split("T")[0];
}

const capitalise = (text) => (text ? text.charAt(0).toUpperCase() + text.slice(1) : text);

/**
 * How a vendor supplies a product, as a badge: a pack in the catalogue ("Pack of 12"), a unit
 * product this vendor sells by its own pack ("Carton of 24"), or by the unit.
 */
function SupplyBadge({ vendorProduct: vp, compact = false }) {
  const base = `inline-flex items-center gap-1 rounded-full font-semibold ${compact ? "px-1.5 py-0.5 text-[10px]" : "px-2 py-0.5 text-[11px]"}`;
  if (isCataloguePack(vp)) {
    return (
      <span className={`${base} bg-purple-100 text-purple-700`} title="A pack in the product list, ordered as itself">
        <Package size={compact ? 10 : 11} /> Pack of {vp.qtyPerPack}
      </span>
    );
  }
  const size = normalizeSupplyPackSize(vp?.supplyPackSize);
  if (size > 1) {
    const label = capitalise(String(vp?.supplyPackLabel || "pack").trim().toLowerCase());
    return (
      <span className={`${base} bg-blue-100 text-blue-700`} title={`A unit product this vendor supplies by the ${label.toLowerCase()}: one = ${size} units`}>
        <Boxes size={compact ? 10 : 11} /> {label} of {size}
      </span>
    );
  }
  return <span className={`${base} bg-gray-100 text-gray-600`}>Unit</span>;
}

function createEmptyVendorProduct({ isNewProductCard = false } = {}) {
  return {
    product: "",
    productName: "",
    price: 0,
    packType: "unit",
    qtyPerPack: 1,
    // How this vendor supplies it: 1 means by the unit (see lib/supplyPacks).
    supplyPackSize: 1,
    supplyPackLabel: "",
    isNewProductCard,
  };
}

const VENDOR_DRAFT_KEY = "vendors:formDraft";
const VENDOR_PENDING_PRODUCT_KEY = "vendors:pendingProduct";

function createEmptyForm() {
  return {
    companyName: "", vendorRep: "", repPhone: "", email: "",
    address: "", mainProduct: "", bankName: "", accountName: "",
    accountNumber: "", isActive: true, products: [createEmptyVendorProduct()],
  };
}

export default function VendorsPage() {
  const router = useRouter();
  const { progress, start, complete } = useProgress();
  const [vendors, setVendors] = useState([]);
  const [allProducts, setAllProducts] = useState([]);
  const [loading, setLoading] = useState(true);
  const [showForm, setShowForm] = useState(false);
  const [editingVendor, setEditingVendor] = useState(null);
  const [expandedIndex, setExpandedIndex] = useState(null);
  const [search, setSearch] = useState("");
  const [saving, setSaving] = useState(false);
  const [deleteConfirm, setDeleteConfirm] = useState(null);
  const [productSearchMap, setProductSearchMap] = useState({});
  const [activeProductDropdown, setActiveProductDropdown] = useState(null);
  const productsEndRef = useRef(null);

  // Order form state
  const [selectedVendor, setSelectedVendor] = useState(null);
  const [orderForm, setOrderForm] = useState({ date: getToday(), contact: "", products: [] });
  const [orders, setOrders] = useState([]); // staged orders before submit
  const [stockOrders, setStockOrders] = useState([]); // submitted, waiting to be received
  const [loadingStockOrders, setLoadingStockOrders] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [editingOrder, setEditingOrder] = useState(false);
  const orderFormRef = useRef(null);
  const orderSummaryRef = useRef(null);
  // A suggested order for the vendor (lib/vendorOrderPlan.js): it fills the quantities, to be edited
  const [suggestion, setSuggestion] = useState(null);
  const [suggesting, setSuggesting] = useState(false);
  const [coverDays, setCoverDays] = useState(14);

  const [form, setForm] = useState(() => createEmptyForm());

  useEffect(() => { fetchVendors(); fetchProducts(); fetchStockOrders(); }, []);

  useEffect(() => {
    if (typeof window === "undefined") return;

    const rawDraft = window.sessionStorage.getItem(VENDOR_DRAFT_KEY);
    if (!rawDraft) return;

    try {
      const draft = JSON.parse(rawDraft);
      if (!draft?.form) return;

      setForm({
        ...createEmptyForm(),
        ...draft.form,
        products: Array.isArray(draft.form.products) && draft.form.products.length > 0
          ? draft.form.products.map((product) => ({
              ...createEmptyVendorProduct(),
              ...product,
              isNewProductCard: Boolean(product?.isNewProductCard),
            }))
          : [createEmptyVendorProduct()],
      });
      setEditingVendor(draft.editingVendor || null);
      setShowForm(true);
    } catch {
      window.sessionStorage.removeItem(VENDOR_DRAFT_KEY);
    }
  }, []);

  useEffect(() => {
    if (typeof window === "undefined") return;

    const rawPendingProduct = window.sessionStorage.getItem(VENDOR_PENDING_PRODUCT_KEY);
    if (!rawPendingProduct) return;

    try {
      const pending = JSON.parse(rawPendingProduct);
      const rowIndex = Number.isInteger(pending?.rowIndex) ? pending.rowIndex : 0;
      const matchedProduct = allProducts.find((product) => product._id === pending?.product?._id);
      const resolvedProduct = matchedProduct || pending?.product;

      if (!resolvedProduct?._id) return;

      setForm((prev) => {
        const products = Array.isArray(prev.products) && prev.products.length > 0
          ? [...prev.products]
          : [createEmptyVendorProduct()];

        while (products.length <= rowIndex) {
          products.push(createEmptyVendorProduct());
        }

        products[rowIndex] = {
          ...products[rowIndex],
          product: resolvedProduct._id,
          productName: resolvedProduct.name || products[rowIndex].productName || "",
          price: Number(products[rowIndex].price || resolvedProduct.price || 0),
          packType: resolvedProduct.packType || products[rowIndex].packType || "unit",
          qtyPerPack: resolvedProduct.qtyPerPack || products[rowIndex].qtyPerPack || 1,
        };

        return { ...prev, products };
      });
      setProductSearchMap((prev) => ({
        ...prev,
        [rowIndex]: resolvedProduct.name || "",
      }));
      setShowForm(true);
    } catch {
      // Ignore invalid session data.
    } finally {
      window.sessionStorage.removeItem(VENDOR_PENDING_PRODUCT_KEY);
      window.sessionStorage.removeItem(VENDOR_DRAFT_KEY);
    }
  }, [allProducts]);

  async function fetchVendors() {
    try {
      start();
      const res = await apiClient.get("/api/vendors");
      const list = res.data?.vendors || res.data;
      setVendors(Array.isArray(list) ? list : []);
      complete();
    } catch { complete(); } finally { setLoading(false); }
  }

  async function fetchProducts() {
    try {
      const res = await apiClient.get("/api/products?names=true");
      const list = res.data?.data || res.data?.products || res.data;
      setAllProducts(Array.isArray(list) ? list : []);
    } catch { }
  }

  async function fetchStockOrders() {
    setLoadingStockOrders(true);
    try {
      const res = await apiClient.get("/api/stock-orders?stage=Submitted");
      const list = res.data?.orders || res.data;
      setStockOrders(Array.isArray(list) ? list : []);
    } catch {
      setStockOrders([]);
    } finally {
      setLoadingStockOrders(false);
    }
  }

  function addVendorProduct() {
    setForm((prev) => ({
      ...prev,
      products: [...prev.products, createEmptyVendorProduct({ isNewProductCard: true })],
    }));
    setTimeout(() => productsEndRef.current?.scrollIntoView({ behavior: "smooth", block: "nearest" }), 50);
  }

  function removeVendorProduct(idx) {
    setForm((prev) => ({
      ...prev,
      products: prev.products.filter((_, i) => i !== idx).length > 0
        ? prev.products.filter((_, i) => i !== idx)
        : [createEmptyVendorProduct()],
    }));
  }

  function updateVendorProduct(idx, field, value) {
    setForm((prev) => {
      const products = [...prev.products];
      if (field === "product") {
        const selected = allProducts.find((p) => p._id === value);
        products[idx] = {
          ...products[idx],
          product: value,
          productName: selected?.name || "",
          price: products[idx]?.price || Number(selected?.costPrice || 0),
          packType: selected?.packType || "unit",
          qtyPerPack: selected?.qtyPerPack || 1,
        };
      } else {
        products[idx] = { ...products[idx], [field]: value };
      }
      return { ...prev, products };
    });
  }

  function setProductSearchValue(index, value) {
    setProductSearchMap((prev) => ({ ...prev, [index]: value }));
  }

  function clearVendorDraftState() {
    if (typeof window === "undefined") return;
    window.sessionStorage.removeItem(VENDOR_DRAFT_KEY);
    window.sessionStorage.removeItem(VENDOR_PENDING_PRODUCT_KEY);
  }

  function persistVendorDraft() {
    if (typeof window === "undefined") return;

    window.sessionStorage.setItem(
      VENDOR_DRAFT_KEY,
      JSON.stringify({
        form,
        editingVendor: editingVendor ? { _id: editingVendor._id } : null,
      })
    );
  }

  function openCreateProduct(rowIndex) {
    persistVendorDraft();
    router.push({
      pathname: "/products/new",
      query: {
        returnTo: "/manage/vendors",
        returnRow: String(rowIndex),
      },
    });
  }

  function getFilteredProductOptions(index) {
    const searchValue = String(productSearchMap[index] || "").trim().toLowerCase();
    if (!searchValue) return allProducts;

    return allProducts.filter((product) =>
      [product?.name, product?.barcode, product?.description, product?.category]
        .filter(Boolean)
        .some((field) => String(field).toLowerCase().includes(searchValue))
    );
  }

  async function handleSave(e) {
    e.preventDefault();
    setSaving(true);
    try {
      const payload = {
        ...form,
        products: (form.products || []).map(({ isNewProductCard, ...product }) => product),
      };

      if (editingVendor) {
        await apiClient.put(`/api/vendors/${editingVendor._id}`, payload);
      } else {
        await apiClient.post("/api/vendors", payload);
      }
      setShowForm(false);
      setEditingVendor(null);
      setForm(createEmptyForm());
      setProductSearchMap({});
      clearVendorDraftState();
      fetchVendors();
    } catch (err) {
      await showAlertDialog({
        title: "Vendor save failed",
        message: err.response?.data?.error || "Failed to save vendor",
        tone: "danger",
      });
    } finally { setSaving(false); }
  }

  async function handleDelete(id) {
    try {
      await apiClient.delete(`/api/vendors/${id}`);
      setDeleteConfirm(null);
      fetchVendors();
    } catch (err) {
      await showAlertDialog({
        title: "Vendor delete failed",
        message: err.response?.data?.error || "Failed to delete vendor",
        tone: "danger",
      });
    }
  }

  function openEdit(vendor) {
    setForm({
      companyName: vendor.companyName || "",
      vendorRep: vendor.vendorRep || "",
      repPhone: vendor.repPhone || "",
      email: vendor.email || "",
      address: vendor.address || "",
      mainProduct: vendor.mainProduct || "",
      bankName: vendor.bankName || "",
      accountName: vendor.accountName || "",
      accountNumber: vendor.accountNumber || "",
      isActive: vendor.isActive !== false,
      products: (vendor.products || []).length > 0
        ? (vendor.products || []).map((p) => ({
            product: p.product?._id || p.product || "",
            productName: p.productName || p.product?.name || "",
            price: p.price || 0,
            packType: p.packType || "unit",
            qtyPerPack: p.qtyPerPack || 1,
            // How this vendor supplies it. Left out, a unit product registered as a carton of 24
            // opened as a single unit, and saving the vendor wiped the carton.
            supplyPackSize: normalizeSupplyPackSize(p.supplyPackSize),
            supplyPackLabel: p.supplyPackLabel || "",
            isNewProductCard: false,
          }))
        : [createEmptyVendorProduct()],
    });
    setEditingVendor(vendor);
    setProductSearchMap({});
    setShowForm(true);
  }

  function openAdd() {
    setForm(createEmptyForm());
    setEditingVendor(null);
    setProductSearchMap({});
    clearVendorDraftState();
    setShowForm(true);
  }

  // Place Order handler - pre-fill form with vendor's products
  function handlePlaceOrder(vendor) {
    setSelectedVendor(vendor);
    const products = (vendor.products || []).map((p) => {
      // With a supply pack, the quantity ordered is a number of packs and the price
      // is the pack price. Catalogue packs keep their own behaviour (size 1 here).
      const supplyPackSize = getSupplyPackSize(p, p.product);
      return {
        _id: p.product?._id || p.product || "",
        name: p.productName || p.product?.name || p.name || "",
        quantity: 0,
        costPrice: p.price || 0,
        supplyPackSize,
        supplyPackLabel: supplyPackSize > 1 ? getSupplyPackLabel(p) : "",
      };
    });
    setOrderForm({
      date: getToday(),
      contact: vendor.repPhone || "",
      products: products.length > 0 ? products : [{ _id: "", name: "", quantity: 0, costPrice: 0, supplyPackSize: 1, supplyPackLabel: "" }],
    });
    setOrders([]);
    setEditingOrder(false);
    setSuggestion(null);
    setTimeout(() => {
      orderFormRef.current?.scrollIntoView({ behavior: "smooth" });
    }, 100);
  }

  /** Fill the form with a suggested order: every quantity worked out, each line saying why. */
  async function suggestOrder(cover = coverDays) {
    if (!selectedVendor?._id || suggesting) return;
    setSuggesting(true);
    try {
      const { data } = await apiClient.post("/api/vendors/order-suggestion", { vendorId: selectedVendor._id, coverDays: cover });
      const plan = data?.plan;
      if (!plan) throw new Error("No suggestion came back");
      const byProduct = new Map(plan.lines.filter((line) => line.productId).map((line) => [String(line.productId), line]));
      setOrderForm((prev) => ({
        ...prev,
        products: prev.products.map((row) => {
          const line = byProduct.get(String(row._id || ""));
          return line ? { ...row, quantity: String(line.packs), suggestion: line } : row;
        }),
      }));
      setSuggestion(plan);
      setCoverDays(plan.coverDays);
    } catch (err) {
      await showAlertDialog({
        title: "Could not suggest an order",
        message: err.response?.data?.error || err.message || "Something went wrong.",
        tone: "danger",
      });
    } finally {
      setSuggesting(false);
    }
  }

  async function handleOrderFormSubmit(e) {
    e.preventDefault();
    const validProducts = orderForm.products.filter((p) => p.name && p.quantity > 0);
    if (validProducts.length === 0) {
      await showAlertDialog({
        title: "No products ready",
        message: "Please add at least one product with quantity.",
        tone: "warning",
      });
      return;
    }
    const newOrders = validProducts.map((prod) => {
      const supplyPackSize = normalizeSupplyPackSize(prod.supplyPackSize);
      return {
        productId: prod._id,
        name: prod.name,
        quantity: Number(prod.quantity),
        price: Number(prod.costPrice),
        total: Number(prod.quantity) * Number(prod.costPrice),
        supplyPackSize,
        supplyPackLabel: supplyPackSize > 1 ? prod.supplyPackLabel || "" : "",
      };
    });
    setOrders((prev) => {
      const nextOrders = [...prev, ...newOrders];
      setTimeout(() => {
        orderSummaryRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
      }, 0);
      return nextOrders;
    });
    // Reset quantities; a suggestion has been used, so its notes go too
    setOrderForm((prev) => ({
      ...prev,
      products: prev.products.map(({ suggestion: _used, ...p }) => ({ ...p, quantity: 0 })),
    }));
  }

  async function handleSubmitOrder() {
    if (orders.length === 0) return;
    setSubmitting(true);
    try {
      const payload = {
        vendor: selectedVendor._id,
        vendorName: selectedVendor.companyName,
        contact: orderForm.contact,
        date: orderForm.date,
        products: orders.map((o) => ({
          productId: o.productId || undefined,
          name: o.name,
          quantity: o.quantity,
          price: o.price,
          total: o.total,
          supplyPackSize: o.supplyPackSize || 1,
          supplyPackLabel: o.supplyPackLabel || "",
        })),
        grandTotal: orders.reduce((sum, o) => sum + o.total, 0),
      };
      // Goes to the stock order list, not straight to the payment tracker: an order
      // can still be merged with others for the same vendor, edited, or dropped, and
      // becomes a purchase order only when it is received.
      await apiClient.post("/api/stock-orders", payload);
        await showAlertDialog({
          title: "Order submitted",
          message: "Stock order submitted. It waits in Submitted Stock Orders until it is received.",
          tone: "success",
        });
      setOrders([]);
      setSelectedVendor(null);
      fetchStockOrders();
    } catch (err) {
        await showAlertDialog({
          title: "Order submission failed",
          message: err.response?.data?.error || "Failed to submit order",
          tone: "danger",
        });
    } finally {
      setSubmitting(false);
    }
  }

  function updateOrderProduct(idx, field, value) {
    setOrderForm((prev) => {
      const products = [...prev.products];
      products[idx] = { ...products[idx], [field]: value };
      return { ...prev, products };
    });
  }

  function addOrderProductRow() {
    setOrderForm((prev) => ({
      ...prev,
      products: [...prev.products, { _id: "", name: "", quantity: 0, costPrice: 0, supplyPackSize: 1, supplyPackLabel: "" }],
    }));
  }

  const filtered = useMemo(() => {
    if (!search.trim()) return vendors;
    const s = search.toLowerCase();
    return vendors.filter((v) =>
      v.companyName?.toLowerCase().includes(s) ||
      v.vendorRep?.toLowerCase().includes(s) ||
      v.mainProduct?.toLowerCase().includes(s)
    );
  }, [search, vendors]);

  const orderGrandTotal = useMemo(() =>
    orderForm.products.reduce((sum, p) => sum + (Number(p.quantity) || 0) * (Number(p.costPrice) || 0), 0),
  [orderForm.products]);

  if (loading) return <Layout><Loader /></Layout>;

  return (
    <Layout>
      <div className="page-container">
        <div className="max-w-6xl mx-auto space-y-4 sm:space-y-6">
          <div className="page-header">
            <h1 className="page-title">Vendor Management</h1>
          </div>

          {/* Vendor Section */}
          <section className="content-card relative">
            <div className="flex flex-col mb-4 sm:flex-row sm:items-center gap-4 sm:gap-6 w-full">
              <label htmlFor="searchVendor" className="text-sm font-medium text-gray-700 whitespace-nowrap">
                Search
              </label>
              <input
                id="searchVendor"
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search vendor or product..."
                className="flex-grow border border-gray-300 focus:border-blue-500 focus:ring-blue-500 rounded-md px-3 py-2 text-sm transition-all duration-200"
              />
            </div>

            <div className="flex justify-between items-center mb-4">
              <h2 className="text-xl font-semibold text-gray-800">Vendors</h2>
              <button
                onClick={openAdd}
                className="bg-blue-600 text-white px-4 py-2 rounded hover:bg-blue-700 text-sm"
              >
                + Add Vendor
              </button>
            </div>

            {/* Vendor Card Grid */}
            {filtered.length === 0 ? (
              <div className="text-center py-12 text-gray-500">
                {search ? "No vendors match your search" : "No vendors yet. Click Add Vendor to get started."}
              </div>
            ) : (
              <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-3">
                {filtered.map((vendor, index) => {
                  const isExpanded = expandedIndex === index;
                  return (
                    <motion.div
                      key={vendor._id}
                      className={`rounded-xl border shadow-sm cursor-pointer transition-all duration-200 ${
                        isExpanded
                          ? "col-span-2 sm:col-span-3 lg:col-span-4 bg-blue-50 border-blue-300"
                          : "bg-white border-gray-200 hover:shadow-md hover:border-blue-200"
                      }`}
                      onClick={() => setExpandedIndex(isExpanded ? null : index)}
                    >
                      <div className="p-3 sm:p-4">
                        <div className="flex items-center justify-between mb-1">
                          <h3 className="font-semibold text-gray-800 text-sm sm:text-base truncate">
                            {vendor.companyName}
                          </h3>
                          <span className={`text-[10px] px-2 py-0.5 rounded-full font-medium ${
                            isExpanded ? "bg-blue-200 text-blue-800" : "bg-green-100 text-green-700"
                          }`}>
                            {isExpanded ? "Expanded" : "Open"}
                          </span>
                        </div>
                        {vendor.mainProduct && (
                          <p className="text-xs text-gray-500 truncate">{vendor.mainProduct}</p>
                        )}
                      </div>

                      <AnimatePresence>
                        {isExpanded && (
                          <motion.div
                            initial={{ opacity: 0, height: 0 }}
                            animate={{ opacity: 1, height: "auto" }}
                            exit={{ opacity: 0, height: 0 }}
                            transition={{ duration: 0.12, ease: "easeOut" }}
                            className="overflow-hidden"
                          >
                            <div className="px-3 sm:px-4 pb-3 sm:pb-4 space-y-3 border-t border-blue-200 pt-3">
                              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2 text-sm text-gray-700">
                                {vendor.vendorRep && (
                                  <div className="flex items-center gap-1.5">
                                    <User size={13} className="text-gray-400" />
                                    <span>Rep: {vendor.vendorRep}</span>
                                  </div>
                                )}
                                {vendor.repPhone && (
                                  <div className="flex items-center gap-1.5">
                                    <Phone size={13} className="text-gray-400" />
                                    <span>{vendor.repPhone}</span>
                                  </div>
                                )}
                                {vendor.mainProduct && (
                                  <div className="flex items-center gap-1.5">
                                    <Package size={13} className="text-gray-400" />
                                    <span>{vendor.mainProduct}</span>
                                  </div>
                                )}
                                {vendor.products?.length > 0 && (
                                  <div className="flex items-center gap-1.5">
                                    <ShoppingCart size={13} className="text-gray-400" />
                                    <span>{vendor.products.length} product{vendor.products.length !== 1 ? "s" : ""}</span>
                                  </div>
                                )}
                                {vendor.email && (
                                  <div className="flex items-center gap-1.5">
                                    <Mail size={13} className="text-gray-400" />
                                    <span>{vendor.email}</span>
                                  </div>
                                )}
                                {vendor.address && (
                                  <div className="flex items-center gap-1.5">
                                    <MapPin size={13} className="text-gray-400" />
                                    <span className="truncate">{vendor.address}</span>
                                  </div>
                                )}
                              </div>

                              {/* Vendor Products List */}
                              {vendor.products?.length > 0 && (
                                <div className="mt-3 bg-gray-50 rounded-lg p-3">
                                  <h4 className="text-xs font-semibold text-gray-500 uppercase tracking-wide mb-2">Supplied Products</h4>
                                  <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2">
                                    {vendor.products.map((p, i) => {
                                      const byVendorPack = !isCataloguePack(p) && normalizeSupplyPackSize(p.supplyPackSize) > 1;
                                      return (
                                        <div
                                          key={i}
                                          className={`flex items-center justify-between bg-white rounded-lg px-3 py-2 border text-xs ${byVendorPack ? "border-blue-200" : isCataloguePack(p) ? "border-purple-200" : "border-gray-200"}`}
                                        >
                                          <span className="font-medium text-gray-700 truncate" title={p.productName || p.product?.name || ""}>
                                            {p.productName || p.product?.name || "Unnamed"}
                                          </span>
                                          <div className="flex items-center gap-2 shrink-0 ml-2">
                                            <SupplyBadge vendorProduct={p} compact />
                                            {p.price > 0 && (
                                              <span className="text-blue-600 font-semibold">
                                                {formatCurrency(p.price)}
                                                {byVendorPack && <span className="font-normal text-gray-500">/{String(p.supplyPackLabel || "pack").toLowerCase()}</span>}
                                              </span>
                                            )}
                                          </div>
                                        </div>
                                      );
                                    })}
                                  </div>
                                </div>
                              )}

                              <div className="flex gap-2 pt-1">
                                <button
                                  onClick={(e) => { e.stopPropagation(); handlePlaceOrder(vendor); }}
                                  className="flex items-center gap-1.5 bg-green-600 hover:bg-green-700 text-white px-4 py-2 rounded-lg text-sm font-medium transition"
                                >
                                  <ShoppingCart size={14} /> Place Order
                                </button>
                                <button
                                  onClick={(e) => { e.stopPropagation(); openEdit(vendor); }}
                                  className="flex items-center gap-1.5 bg-blue-600 hover:bg-blue-700 text-white px-4 py-2 rounded-lg text-sm font-medium transition"
                                >
                                  <Edit size={14} /> Edit
                                </button>
                                <button
                                  onClick={(e) => { e.stopPropagation(); setDeleteConfirm(vendor._id); }}
                                  className="flex items-center gap-1.5 bg-red-100 hover:bg-red-200 text-red-700 px-3 py-2 rounded-lg text-sm font-medium transition"
                                >
                                  <Trash2 size={14} />
                                </button>
                              </div>
                            </div>

                            {/* Delete confirm */}
                            {deleteConfirm === vendor._id && (
                              <div className="border-t border-red-200 bg-red-50 px-4 py-3 flex items-center justify-between">
                                <span className="text-sm text-red-700">Delete this vendor?</span>
                                <div className="flex gap-2">
                                  <button onClick={(e) => { e.stopPropagation(); setDeleteConfirm(null); }} className="px-3 py-1 text-sm rounded-lg border border-gray-300 bg-white hover:bg-gray-50">Cancel</button>
                                  <button onClick={(e) => { e.stopPropagation(); handleDelete(vendor._id); }} className="px-3 py-1 text-sm rounded-lg bg-red-600 text-white hover:bg-red-700">Delete</button>
                                </div>
                              </div>
                            )}
                          </motion.div>
                        )}
                      </AnimatePresence>
                    </motion.div>
                  );
                })}
              </div>
            )}
          </section>

          {/* Order Form */}
          {selectedVendor && (
            <form
              ref={orderFormRef}
              onSubmit={handleOrderFormSubmit}
              onKeyDown={blockEnterSubmit}
              className="bg-white p-3 sm:p-6 rounded shadow space-y-4 sm:space-y-6"
            >
              {/* Vendor Info Header */}
              <div className="p-3 sm:p-5 rounded-xl shadow-md border border-gray-200" style={{ backgroundColor: 'var(--surface-card-alt)' }}>
                <div className="flex flex-col sm:flex-row sm:items-center justify-between px-3 sm:px-4 py-3 bg-blue-50 border border-blue-200 rounded-xl shadow-sm mb-4 gap-2">
                  <h2 className="text-base sm:text-xl font-bold text-blue-900 flex items-center gap-2">
                    <Package size={20} />
                    Vendor Order:{" "}
                    <span className="text-blue-700 font-semibold">
                      {selectedVendor.mainProduct || selectedVendor.companyName}
                    </span>
                  </h2>
                  <span className="text-xs sm:text-sm font-medium text-blue-700 bg-blue-100 border border-blue-300 px-3 py-1 rounded-full shadow-sm">
                    Order Mode
                  </span>
                </div>
                <div className="mt-3 text-sm text-gray-700 space-y-1">
                  <p><strong>Company:</strong> {selectedVendor.companyName}</p>
                  {selectedVendor.vendorRep && <p><strong>Representative:</strong> {selectedVendor.vendorRep}</p>}
                  {selectedVendor.repPhone && <p><strong>Phone:</strong> {selectedVendor.repPhone}</p>}
                </div>
              </div>

              {/* Date & Contact */}
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 sm:gap-4">
                <div>
                  <label className="block text-sm font-medium text-gray-700 mb-1">Date</label>
                  <input type="date" value={orderForm.date} onChange={(e) => setOrderForm({ ...orderForm, date: e.target.value })} className="w-full border p-2 rounded text-sm" required />
                </div>
                <div>
                  <label className="block text-sm font-medium text-gray-700 mb-1">Supplier</label>
                  <input type="text" value={selectedVendor.companyName} disabled className="w-full border p-2 rounded text-sm bg-gray-50" />
                </div>
                <div>
                  <label className="block text-sm font-medium text-gray-700 mb-1">Contact</label>
                  <input type="text" value={orderForm.contact} onChange={(e) => setOrderForm({ ...orderForm, contact: e.target.value })} placeholder="Phone number" className="w-full border p-2 rounded text-sm" />
                </div>
              </div>

              {/* A suggested order, worked out from sales, stock, orders and the season */}
              <div className="rounded-xl border border-violet-200 bg-violet-50 p-3 sm:p-4" data-order-suggestion>
                <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
                  <div>
                    <p className="flex items-center gap-2 font-semibold text-violet-900">
                      <Sparkles size={16} aria-hidden="true" /> Suggest an order
                    </p>
                    <p className="text-xs text-violet-800">
                      Quantities worked out from sales, stock, what is already on order, your past orders with this vendor and the season. Every line stays editable.
                    </p>
                  </div>
                  <div className="flex items-end gap-2">
                    <label className="text-xs text-violet-900">
                      <span className="block mb-1">Order to last (days)</span>
                      <input
                        type="number"
                        min="1"
                        max="120"
                        name="coverDays"
                        value={coverDays}
                        onChange={(e) => setCoverDays(e.target.value)}
                        className="w-24 border border-violet-300 rounded px-2 py-1.5 text-sm bg-white"
                      />
                    </label>
                    <button
                      type="button"
                      onClick={() => suggestOrder()}
                      disabled={suggesting}
                      className="inline-flex items-center gap-1.5 rounded bg-violet-600 px-3 py-2 text-sm font-medium text-white hover:bg-violet-700 disabled:opacity-60"
                    >
                      <Sparkles size={14} aria-hidden="true" />
                      {suggesting ? "Working it out…" : suggestion ? "Suggest again" : "Suggest order"}
                    </button>
                  </div>
                </div>
                {suggestion && (
                  <div className="mt-3 border-t border-violet-200 pt-3 text-sm text-violet-950 space-y-1" data-suggestion-summary>
                    <p className="font-medium">{suggestion.summary}</p>
                    <ul className="text-xs text-violet-900 space-y-0.5">
                      <li>
                        Delivery: about {suggestion.leadDays} day{suggestion.leadDays === 1 ? "" : "s"}
                        {suggestion.leadFromRecords
                          ? ` (from your last ${suggestion.leadSamples} deliveries from them)`
                          : " (no deliveries from them recorded yet)"}
                        {" "}· order to last {suggestion.coverDays} days after it arrives.
                      </li>
                      {suggestion.cycleDays && (
                        <li>
                          You usually order from them about every {suggestion.cycleDays} day{suggestion.cycleDays === 1 ? "" : "s"}
                          {suggestion.lastOrderedAt ? `, last on ${shortDate(suggestion.lastOrderedAt)}` : ""}.
                          {Number(suggestion.cycleDays) !== Number(suggestion.coverDays) && (
                            <button
                              type="button"
                              onClick={() => suggestOrder(suggestion.cycleDays)}
                              className="ml-2 underline font-medium"
                            >
                              Order for {suggestion.cycleDays} days instead
                            </button>
                          )}
                        </li>
                      )}
                      <li>
                        {suggestion.aiUsed
                          ? `Season${suggestion.season ? `: ${suggestion.season}` : ""} (AI's judgement, kept between ½× and 2×; last year's sales are used where there are any).`
                          : `Season from last year's sales only: the AI was not available (${suggestion.aiError || "no answer"}).`}
                      </li>
                      <li>Suggested total: <strong>{formatCurrency(suggestion.total)}</strong></li>
                    </ul>
                  </div>
                )}
              </div>

              {/* Products */}
              {orderForm.products.length > 0 && (
                <div className="space-y-4">
                  <div className="flex justify-between items-center">
                    <h2 className="text-lg font-semibold text-gray-700">Products</h2>
                    <div className="flex gap-2">
                      <button
                        type="button"
                        onClick={addOrderProductRow}
                        className="text-sm text-blue-600 bg-blue-50 hover:bg-blue-100 px-3 py-1 rounded flex items-center gap-1"
                      >
                        <Plus size={14} /> Add Row
                      </button>
                      <button
                        type="button"
                        onClick={async () => {
                          const shouldClear = await showConfirmDialog({
                            title: "Clear vendor order form?",
                            message: "This will remove the current staged order lines.",
                            tone: "warning",
                            confirmLabel: "Clear form",
                            cancelLabel: "Keep editing",
                          });
                          if (!shouldClear) return;
                          setSelectedVendor(null);
                          setOrders([]);
                        }}
                        className="text-sm text-red-600 bg-red-100 hover:bg-red-200 px-3 py-1 rounded"
                      >
                        × Clear All
                      </button>
                    </div>
                  </div>

                  {orderForm.products.map((product, index) => {
                    const packSize = normalizeSupplyPackSize(product.supplyPackSize);
                    const packLabel = (product.supplyPackLabel || "pack").toLowerCase();
                    const { stockQuantity, unitCost, lineTotal } = orderLineToStock({
                      quantity: product.quantity,
                      price: product.costPrice,
                      supplyPackSize: packSize,
                    });
                    return (
                    <div key={index} className="bg-gray-50 border border-gray-200 rounded-lg p-3 space-y-2">
                      <div className="grid grid-cols-1 sm:grid-cols-4 gap-2">
                        <div className="sm:col-span-2">
                          <label className="block text-xs text-gray-500 mb-1">Product Name</label>
                          <input
                            type="text"
                            value={product.name}
                            onChange={(e) => updateOrderProduct(index, "name", e.target.value)}
                            placeholder="Product name"
                            className="w-full border border-gray-300 rounded px-3 py-2 text-sm"
                            required
                          />
                        </div>
                        <div>
                          <label className="block text-xs text-gray-500 mb-1">
                            {packSize > 1 ? `Quantity (${packLabel}s of ${packSize})` : "Quantity"}
                          </label>
                          <input
                            type="number"
                            min="0"
                            value={product.quantity}
                            onChange={(e) => updateOrderProduct(index, "quantity", e.target.value)}
                            className="w-full border border-gray-300 rounded px-3 py-2 text-sm"
                          />
                        </div>
                        <div>
                          <label className="block text-xs text-gray-500 mb-1">
                            {packSize > 1 ? `Cost per ${packLabel}` : "Cost Price"}
                          </label>
                          <input
                            type="number"
                            min="0"
                            step="0.01"
                            value={product.costPrice}
                            onChange={(e) => updateOrderProduct(index, "costPrice", e.target.value)}
                            className="w-full border border-gray-300 rounded px-3 py-2 text-sm"
                          />
                        </div>
                      </div>
                      <div className="flex flex-wrap items-center justify-between gap-2 text-sm text-gray-600">
                        {packSize > 1 && (
                          <span className="text-xs text-blue-700">
                            {stockQuantity.toLocaleString()} units into stock · {formatCurrency(unitCost)} a unit
                          </span>
                        )}
                        <span className="ml-auto">
                          Subtotal: <span className="font-semibold text-blue-700">{formatCurrency(lineTotal)}</span>
                        </span>
                      </div>
                      {product.suggestion && (
                        <p className={`text-xs ${suggestionTone(product.suggestion.flags)}`} data-suggestion-line>
                          <strong>
                            Suggested {product.suggestion.packs}
                            {packSize > 1 ? ` ${packLabel}${product.suggestion.packs === 1 ? "" : "s"}` : ""}
                            {String(product.quantity) !== String(product.suggestion.packs) ? " (you changed it)" : ""}:
                          </strong>{" "}
                          {product.suggestion.reason}
                        </p>
                      )}
                    </div>
                    );
                  })}

                  <div className="flex justify-between w-full text-right font-medium pt-2">
                    <div className="text-gray-700">Total</div>
                    <div className="font-semibold text-blue-700 text-lg">
                      {formatCurrency(orderGrandTotal)}
                    </div>
                  </div>
                </div>
              )}

              <div className="text-right">
                <button type="submit" className="bg-blue-600 text-white px-6 py-2 rounded hover:bg-blue-700 font-medium">
                  Add Order
                </button>
              </div>
            </form>
          )}

          {/* Order Review / Summary */}
          {orders.length > 0 && (
            <section ref={orderSummaryRef} className="content-card space-y-4 sm:space-y-6">
              <h2 className="text-lg sm:text-xl font-bold text-gray-800 border-b pb-2">Stock Order Summary</h2>
              <div className="overflow-x-auto">
                <table className="min-w-full text-sm text-left border border-gray-200">
                  <thead className="bg-blue-50 text-gray-700 uppercase tracking-wide">
                    <tr>
                      <th className="px-4 py-2 border">#</th>
                      <th className="px-4 py-2 border">Product Name</th>
                      <th className="px-4 py-2 border">Quantity</th>
                      <th className="px-4 py-2 border">Into stock</th>
                      <th className="px-4 py-2 border">Price</th>
                      <th className="px-4 py-2 border">Total</th>
                    </tr>
                  </thead>
                  <tbody className="text-gray-800">
                    {orders.map((item, index) => (
                      <tr key={index} className="hover:bg-gray-50 transition-all">
                        <td className="px-4 py-2 border">{index + 1}</td>
                        <td className="px-4 py-2 border">{item.name}</td>
                        <td className="px-4 py-2 border">
                          {editingOrder ? (
                            <input type="number" min={0} value={item.quantity}
                              onChange={(e) => { const u = [...orders]; u[index].quantity = parseFloat(e.target.value) || 0; u[index].total = u[index].quantity * u[index].price; setOrders(u); }}
                              className="w-16 border rounded px-1 py-0.5 text-sm" />
                          ) : item.quantity}
                          {(item.supplyPackSize || 1) > 1 && (
                            <span className="ml-1 text-xs text-gray-500">
                              {(item.supplyPackLabel || "pack").toLowerCase()}{Number(item.quantity) === 1 ? "" : "s"}
                            </span>
                          )}
                        </td>
                        <td className="px-4 py-2 border text-gray-600">
                          {((item.supplyPackSize || 1) * (Number(item.quantity) || 0)).toLocaleString()} units
                        </td>
                        <td className="px-4 py-2 border">
                          {editingOrder ? (
                            <input type="number" min={0} step={0.01} value={item.price}
                              onChange={(e) => { const u = [...orders]; u[index].price = parseFloat(e.target.value) || 0; u[index].total = u[index].quantity * u[index].price; setOrders(u); }}
                              className="w-20 border rounded px-1 py-0.5 text-sm" />
                          ) : formatCurrency(item.price)}
                        </td>
                        <td className="px-4 py-2 border font-semibold">{formatCurrency(item.total)}</td>
                      </tr>
                    ))}
                  </tbody>
                  <tfoot>
                    <tr className="bg-blue-100 text-blue-800 font-bold">
                      <td colSpan="5" className="px-4 py-2 text-right border">Grand Total:</td>
                      <td className="px-4 py-2 border">{formatCurrency(orders.reduce((sum, o) => sum + o.total, 0))}</td>
                    </tr>
                  </tfoot>
                </table>
              </div>

              <div className="flex flex-wrap justify-end items-center gap-3 mt-4">
                {editingOrder ? (
                  <>
                    <button onClick={() => setEditingOrder(false)}
                      className="px-4 py-2 text-sm font-medium text-gray-700 bg-gray-100 rounded-md hover:bg-gray-200 transition-all shadow-sm">Cancel Edit</button>
                    <button onClick={() => { setEditingOrder(false); }}
                      className="px-5 py-2 text-sm font-semibold bg-yellow-500 text-white rounded-sm hover:bg-yellow-600 transition-all shadow-sm">
                      Save Edit
                    </button>
                  </>
                ) : (
                  <button onClick={() => setEditingOrder(true)}
                    className="px-5 py-2 text-sm font-semibold border border-red-600 text-red-600 hover:bg-red-600 hover:text-white rounded-sm transition-all shadow-sm">
                    Edit Order
                  </button>
                )}
                {!editingOrder && (
                  <button onClick={handleSubmitOrder}
                    className="px-6 py-3 text-sm font-semibold bg-green-600 text-white rounded-sm hover:bg-green-700 transition-all shadow-sm"
                    disabled={submitting}>
                    {submitting ? "Processing Order..." : "Submit Order"}
                  </button>
                )}
              </div>
            </section>
          )}

          {/* Orders placed and waiting to be received */}
          <StockOrderList orders={stockOrders} loading={loadingStockOrders} onChanged={fetchStockOrders} />
        </div>
      </div>

      {/* Vendor Form Modal */}
      {showForm && (
        <div className="fixed inset-0 bg-black/50 z-50 flex items-center justify-center p-2 sm:p-6">
          <div className="bg-white rounded-xl shadow-2xl w-full max-w-5xl max-h-[94vh] flex flex-col overflow-hidden">
            <div className="flex items-center justify-between px-5 py-4 border-b border-gray-200 shrink-0">
              <h2 className="text-lg font-bold text-gray-800">{editingVendor ? "Edit Vendor" : "Add Vendor"}</h2>
              <button onClick={() => { setShowForm(false); setEditingVendor(null); }} className="p-1 hover:bg-gray-100 rounded-lg"><X size={20} /></button>
            </div>
            {/* The vendor's details stay put on the left; the products they supply scroll on the
                right, so a vendor with 30 products does not push the details off the screen. On a
                phone the two stack, and the product list still scrolls in its own box. */}
            {/* A scanner's Enter fills a box, it does not save the vendor: Save does */}
            <form onSubmit={handleSave} onKeyDown={blockEnterSubmit} className="flex-1 min-h-0 flex flex-col">
              <div className="flex-1 min-h-0 overflow-y-auto lg:overflow-hidden lg:grid lg:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]">
              <div className="p-5 space-y-4 lg:overflow-y-auto lg:border-r border-gray-200">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div className="sm:col-span-2">
                  <label className="block text-sm font-medium text-gray-700 mb-1">Company Name *</label>
                  <input type="text" value={form.companyName} onChange={(e) => setForm({ ...form, companyName: e.target.value })} className="w-full border border-gray-300 rounded-lg px-3 py-2 text-sm focus:ring-2 focus:ring-blue-500 focus:border-blue-500" required />
                </div>
                <div>
                  <label className="block text-sm font-medium text-gray-700 mb-1">Contact Person</label>
                  <input type="text" value={form.vendorRep} onChange={(e) => setForm({ ...form, vendorRep: e.target.value })} className="w-full border border-gray-300 rounded-lg px-3 py-2 text-sm focus:ring-2 focus:ring-blue-500 focus:border-blue-500" />
                </div>
                <div>
                  <label className="block text-sm font-medium text-gray-700 mb-1">Phone</label>
                  <input type="tel" value={form.repPhone} onChange={(e) => setForm({ ...form, repPhone: e.target.value })} className="w-full border border-gray-300 rounded-lg px-3 py-2 text-sm focus:ring-2 focus:ring-blue-500 focus:border-blue-500" />
                </div>
                <div>
                  <label className="block text-sm font-medium text-gray-700 mb-1">Email</label>
                  <input type="email" value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} className="w-full border border-gray-300 rounded-lg px-3 py-2 text-sm focus:ring-2 focus:ring-blue-500 focus:border-blue-500" />
                </div>
                <div>
                  <label className="block text-sm font-medium text-gray-700 mb-1">Main Product/Service</label>
                  <input type="text" value={form.mainProduct} onChange={(e) => setForm({ ...form, mainProduct: e.target.value })} className="w-full border border-gray-300 rounded-lg px-3 py-2 text-sm focus:ring-2 focus:ring-blue-500 focus:border-blue-500" />
                </div>
                <div className="sm:col-span-2">
                  <label className="block text-sm font-medium text-gray-700 mb-1">Address</label>
                  <textarea value={form.address} onChange={(e) => setForm({ ...form, address: e.target.value })} rows={2} className="w-full border border-gray-300 rounded-lg px-3 py-2 text-sm focus:ring-2 focus:ring-blue-500 focus:border-blue-500" />
                </div>
              </div>

              {/* Bank Details */}
              <div>
                <h3 className="text-sm font-semibold text-gray-600 mb-2 uppercase tracking-wide">Bank Details</h3>
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                  <div>
                    <label className="block text-xs font-medium text-gray-600 mb-1">Bank Name</label>
                    <input type="text" value={form.bankName} onChange={(e) => setForm({ ...form, bankName: e.target.value })} className="w-full border border-gray-300 rounded-lg px-3 py-2 text-sm focus:ring-2 focus:ring-blue-500 focus:border-blue-500" />
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-gray-600 mb-1">Account Name</label>
                    <input type="text" value={form.accountName} onChange={(e) => setForm({ ...form, accountName: e.target.value })} className="w-full border border-gray-300 rounded-lg px-3 py-2 text-sm focus:ring-2 focus:ring-blue-500 focus:border-blue-500" />
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-gray-600 mb-1">Account Number</label>
                    <input type="text" value={form.accountNumber} onChange={(e) => setForm({ ...form, accountNumber: e.target.value })} className="w-full border border-gray-300 rounded-lg px-3 py-2 text-sm focus:ring-2 focus:ring-blue-500 focus:border-blue-500" />
                  </div>
                </div>
              </div>

              <div className="flex items-center gap-2">
                <input type="checkbox" id="isActive" checked={form.isActive} onChange={(e) => setForm({ ...form, isActive: e.target.checked })} className="h-4 w-4 shrink-0 p-0 rounded border-gray-300 text-blue-600 focus:ring-blue-500" />
                <label htmlFor="isActive" className="text-sm text-gray-700">Active Vendor</label>
              </div>
              </div>

              {/* Vendor Products */}
              <div className="flex flex-col lg:min-h-0 border-t lg:border-t-0 border-gray-200">
                <div className="flex items-center justify-between gap-2 px-5 py-3 border-b border-gray-100 bg-gray-50 shrink-0">
                  <h3 className="text-sm font-semibold text-gray-600 uppercase tracking-wide">
                    Products Supplied <span className="font-medium normal-case text-gray-400">({form.products.filter((p) => p.product || p.productName).length})</span>
                  </h3>
                  <button type="button" onClick={addVendorProduct} className="text-xs font-semibold text-blue-600 hover:text-blue-700 flex items-center gap-1"><Plus size={14} /> Add Product</button>
                </div>
                <div className="p-4 max-h-[60vh] overflow-y-auto lg:max-h-none lg:flex-1 lg:min-h-0">
                {form.products.length === 0 && (
                  <p className="text-xs text-gray-400 mb-2">No products attached yet. Add products this vendor supplies.</p>
                )}
                <div className="space-y-2">
                  {form.products.map((vp, i) => (
                    <div
                      key={i}
                      className={`rounded-xl border-2 p-4 shadow-sm space-y-3 ${
                        vp.isNewProductCard
                          ? "border-blue-200 bg-blue-50/40"
                          : "border-gray-200 bg-white"
                      }`}
                    >
                      {(() => {
                        const filteredOptions = getFilteredProductOptions(i);
                        const isNewProductCard = Boolean(vp.isNewProductCard);
                        const showCreateProductAction = isNewProductCard && !vp.product;

                        return (
                          <>
                      <div className={`flex items-start justify-between gap-3 rounded-lg border px-3 py-2 ${isNewProductCard ? "border-blue-200 bg-white/80" : "border-gray-200 bg-gray-50"}`}>
                        <div className="min-w-0">
                          <p className="text-sm font-semibold text-gray-800 truncate" title={vp.productName || ""}>
                            {vp.productName || `Product ${i + 1}`}
                          </p>
                          {(vp.product || vp.productName) && (
                            <div className="mt-1">
                              <SupplyBadge vendorProduct={vp} />
                            </div>
                          )}
                          <p className="text-[11px] text-gray-500 mt-1">
                            {isNewProductCard
                              ? "This card can create a brand-new product if it is not already in the main product list."
                              : "Use this card to attach an existing product from the main product list to this vendor."}
                          </p>
                        </div>
                        <div className="flex items-center gap-2 shrink-0">
                          <span className={`inline-flex items-center rounded-full px-2.5 py-1 text-[11px] font-semibold ${isNewProductCard ? "bg-blue-100 text-blue-700" : "bg-gray-100 text-gray-600"}`}>
                            {isNewProductCard ? "New product card" : "Existing product card"}
                          </span>
                          <button type="button" onClick={() => removeVendorProduct(i)} className="p-1 text-red-400 hover:text-red-600"><Trash2 size={14} /></button>
                        </div>
                      </div>
                      <div className="flex items-center gap-2">
                        <div className="flex-1 relative">
                          <input
                            type="text"
                            placeholder="Search or select product..."
                            value={productSearchMap[i] ?? vp.productName ?? ""}
                            onChange={(e) => {
                              updateVendorProduct(i, "productName", e.target.value);
                              updateVendorProduct(i, "product", "");
                              setProductSearchValue(i, e.target.value);
                              setActiveProductDropdown(i);
                            }}
                            onFocus={() => {
                              setProductSearchValue(i, vp.productName || "");
                              setActiveProductDropdown(i);
                            }}
                            onKeyDown={(e) => {
                              if (e.key !== "Enter") return;
                              // A scanned barcode picks its product, as a click on it would
                              e.preventDefault();
                              const match = productForEnter(e.currentTarget.value, filteredOptions, allProducts);
                              if (!match) return;
                              updateVendorProduct(i, "product", match._id);
                              setProductSearchValue(i, match.name || "");
                              setActiveProductDropdown(null);
                            }}
                            onBlur={() => setTimeout(() => setActiveProductDropdown(null), 200)}
                            className="w-full border border-gray-300 rounded-lg px-3 py-2 text-sm focus:ring-2 focus:ring-blue-500"
                          />
                          {activeProductDropdown === i && (
                            <div className="absolute z-10 w-full bg-white border border-gray-200 rounded-lg shadow-lg mt-1 max-h-48 overflow-y-auto">
                              {filteredOptions.slice(0, 30).map((p) => (
                                <button
                                  key={p._id}
                                  type="button"
                                  onMouseDown={(e) => e.preventDefault()}
                                  onClick={() => {
                                    updateVendorProduct(i, "product", p._id);
                                    setProductSearchValue(i, p.name || "");
                                    setActiveProductDropdown(null);
                                  }}
                                  className="w-full text-left px-3 py-2 text-sm hover:bg-blue-50 border-b border-gray-100 last:border-0"
                                >
                                  <div className="font-medium text-gray-800 flex items-center gap-1.5 flex-wrap">
                                    {p.name}
                                    {isCataloguePack(p) && (
                                      <span className="text-[10px] font-semibold text-purple-700 bg-purple-100 px-1.5 py-0.5 rounded-full">Pack of {p.qtyPerPack}</span>
                                    )}
                                  </div>
                                  {p.barcode && <div className="text-xs text-gray-400">Barcode: {p.barcode}</div>}
                                </button>
                              ))}
                              {filteredOptions.length === 0 ? (
                                <div className="space-y-2 px-3 py-3 text-xs text-gray-500">
                                  <div>
                                    {isNewProductCard
                                      ? "No products found in the main product list."
                                      : "No products found in the main product list. Use Add Product to open a new product card if you need to create one."}
                                  </div>
                                  {showCreateProductAction && (
                                    <button
                                      type="button"
                                      onMouseDown={(e) => e.preventDefault()}
                                      onClick={() => openCreateProduct(i)}
                                      className="inline-flex items-center gap-1 rounded-md bg-blue-600 px-2.5 py-1.5 text-xs font-semibold text-white hover:bg-blue-700"
                                    >
                                      <Plus size={12} />
                                      Create New Product
                                    </button>
                                  )}
                                </div>
                              ) : null}
                            </div>
                          )}
                          {vp.product && (
                            <button type="button" onClick={() => { updateVendorProduct(i, "product", ""); updateVendorProduct(i, "productName", ""); setProductSearchValue(i, ""); setActiveProductDropdown(null); }} className="absolute right-2 top-2.5 text-gray-400 hover:text-red-500"><X size={14} /></button>
                          )}
                        </div>
                      </div>
                      <div className={`flex items-center justify-between gap-3 rounded-lg border px-3 py-2 text-xs ${isNewProductCard ? "border-blue-100 bg-white/70" : "border-gray-200 bg-gray-50"}`}>
                        <p className="text-gray-500">
                          Selecting an existing product only attaches it to this vendor.
                        </p>
                        {showCreateProductAction && (
                          <Link
                            href={{
                              pathname: "/products/new",
                              query: { returnTo: "/manage/vendors", returnRow: String(i) },
                            }}
                            onClick={() => persistVendorDraft()}
                            className="inline-flex items-center rounded-md bg-blue-600 px-3 py-1.5 font-semibold text-white hover:bg-blue-700"
                          >
                            Create new product
                          </Link>
                        )}
                      </div>
                      {(() => {
                        // A product that is already a pack in the catalogue is ordered as
                        // itself. Only a unit product can be given a supply pack here.
                        const cataloguePack = isCataloguePack(vp);
                        const packSize = normalizeSupplyPackSize(vp.supplyPackSize);
                        const suppliedInPacks = !cataloguePack && packSize > 1;
                        return (
                          <>
                            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                              <div>
                                <label className="block text-xs text-gray-500 mb-1">
                                  {suppliedInPacks ? `Cost per ${(vp.supplyPackLabel || "pack").toLowerCase()}` : "Cost Price"}
                                </label>
                                <input
                                  type="number" min="0" step="0.01" placeholder="Cost price"
                                  value={vp.price}
                                  onChange={(e) => updateVendorProduct(i, "price", Number(e.target.value))}
                                  className="w-full border border-gray-300 rounded-lg px-3 py-2 text-sm text-right focus:ring-2 focus:ring-blue-500"
                                />
                              </div>
                              <div>
                                <label className="block text-xs text-gray-500 mb-1">Units per pack</label>
                                <input
                                  type="number" min="1" step="1" placeholder="1"
                                  value={cataloguePack ? vp.qtyPerPack || 1 : vp.supplyPackSize ?? 1}
                                  disabled={cataloguePack}
                                  onChange={(e) => updateVendorProduct(i, "supplyPackSize", e.target.value === "" ? "" : Number(e.target.value))}
                                  onBlur={(e) => updateVendorProduct(i, "supplyPackSize", normalizeSupplyPackSize(e.target.value))}
                                  onWheel={(e) => e.currentTarget.blur()}
                                  className={`w-full border border-gray-300 rounded-lg px-3 py-2 text-sm text-right ${cataloguePack ? "bg-gray-100 text-gray-500 cursor-not-allowed" : "focus:ring-2 focus:ring-blue-500"}`}
                                />
                              </div>
                              <div>
                                <label className="block text-xs text-gray-500 mb-1">Pack called</label>
                                <input
                                  type="text" placeholder="Carton, bag, crate…"
                                  value={vp.supplyPackLabel || ""}
                                  disabled={cataloguePack || packSize <= 1}
                                  onChange={(e) => updateVendorProduct(i, "supplyPackLabel", e.target.value)}
                                  className={`w-full border border-gray-300 rounded-lg px-3 py-2 text-sm ${cataloguePack || packSize <= 1 ? "bg-gray-100 text-gray-500 cursor-not-allowed" : "focus:ring-2 focus:ring-blue-500"}`}
                                />
                              </div>
                            </div>
                            {cataloguePack ? (
                              <p className="text-xs text-purple-600 bg-purple-50 px-2 py-1 rounded">
                                &quot;{vp.productName}&quot; is already a pack of {vp.qtyPerPack} in the catalogue, so it is ordered in its own packs.
                              </p>
                            ) : suppliedInPacks ? (
                              <p className="text-xs text-blue-700 bg-blue-50 px-2 py-1 rounded">
                                Ordered from this vendor by the {(vp.supplyPackLabel || "pack").toLowerCase()}: 1 = {packSize} units at{" "}
                                {formatCurrency((Number(vp.price) || 0) / packSize)} a unit. Receiving puts {packSize} units into stock for each one.
                                The product itself is unchanged.
                              </p>
                            ) : (
                              <p className="text-xs text-gray-500 px-2">
                                Ordered by the unit. Set units per pack if this vendor only sells it by the carton or bag.
                              </p>
                            )}
                          </>
                        );
                      })()}
                          </>
                        );
                      })()}
                    </div>
                  ))}
                </div>
                <div ref={productsEndRef} />
                </div>
              </div>
              </div>

              <div className="flex gap-3 px-5 py-3 border-t border-gray-200 bg-white shrink-0">
                <button type="button" onClick={() => { setShowForm(false); setEditingVendor(null); setProductSearchMap({}); setForm(createEmptyForm()); clearVendorDraftState(); }} className="flex-1 px-4 py-2 border border-gray-300 rounded-lg text-sm font-medium text-gray-700 hover:bg-gray-50">Cancel</button>
                <button type="submit" disabled={saving} className={`flex-1 px-4 py-2 rounded-lg text-sm font-medium text-white transition ${saving ? "bg-gray-400 cursor-not-allowed" : "bg-blue-600 hover:bg-blue-700"}`}>
                  {saving ? "Saving..." : editingVendor ? "Update Vendor" : "Add Vendor"}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </Layout>
  );
}
