/**
 * Barcode scanners type the code and press Enter. In a form, that Enter submits it: a scan into a
 * vendor's product search saved the vendor before it was finished. These keep a scan where it was
 * typed.
 */

/**
 * For a form's onKeyDown: Enter in a text box does not submit the form. The form is sent with its
 * button (Enter on the button itself still works), and a note can still take a new line.
 */
export function blockEnterSubmit(event) {
  if (event.key !== "Enter") return;
  const target = event.target;
  const tag = target?.tagName;
  if (tag === "TEXTAREA" || tag === "BUTTON" || tag === "A") return;
  if (tag === "INPUT" && ["submit", "button", "reset"].includes(String(target.type || "").toLowerCase())) return;
  event.preventDefault();
}

/** A code as it is compared: dashes and spaces go, and a code of digits loses its leading zeros. */
function codeKey(code) {
  const text = String(code || "").trim().toLowerCase().replace(/[-\s]/g, "");
  return /^\d+$/.test(text) ? text.replace(/^0+/, "") || "0" : text;
}

/**
 * The product a scanned code belongs to, or null. A product can carry several codes in its barcode
 * field, separated by commas, semicolons, spaces or bars.
 */
export function productForCode(code, products = []) {
  const wanted = codeKey(code);
  if (!wanted || wanted.length < 3) return null;
  return (
    products.find((product) =>
      String(product?.barcode || "")
        .split(/[,;|\s]+/)
        .some((one) => one && codeKey(one) === wanted)
    ) || null
  );
}

/**
 * What Enter in a product search box picks: the product the typed code is a barcode of, or else the
 * one product the search found. Null when there is no single answer, and Enter then does nothing.
 */
export function productForEnter(text, results = [], allProducts = results) {
  if (!String(text || "").trim()) return null;
  return productForCode(text, allProducts) || (results.length === 1 ? results[0] : null);
}
