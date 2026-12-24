import { ChevronLeft, ChevronRight } from "lucide-react";

/**
 * Goes through a market list one vendor at a time, in walking order: back, next, or pick one.
 * `stops` come from vendorStops (marketGroups.js); `value` is a stop's key, or "all".
 */
export default function VendorStepper({ stops, value, onChange, countLabel }) {
  const index = stops.findIndex((stop) => stop.key === value);
  const go = (step) => {
    const next = index + step;
    onChange(next < 0 || next >= stops.length ? "all" : stops[next].key);
  };
  const stop = stops[index];

  return (
    <div className="flex items-center gap-1.5">
      <button type="button" onClick={() => go(-1)} disabled={index < 0} className="rounded-lg border theme-border-soft p-2 text-gray-600 hover:bg-gray-50 disabled:opacity-30" aria-label="Previous vendor">
        <ChevronLeft className="h-4 w-4" aria-hidden="true" />
      </button>
      <select value={index < 0 ? "all" : value} onChange={(event) => onChange(event.target.value)} aria-label="Vendor to show" className="form-select min-w-0 flex-1 !py-1.5 text-sm font-semibold sm:max-w-sm">
        <option value="all">All vendors</option>
        {stops.map((entry) => (
          <option key={entry.key} value={entry.key}>
            {entry.name}
            {entry.sectionName ? ` · ${entry.sectionName}` : ""} ({countLabel ? countLabel(entry) : entry.items.length})
          </option>
        ))}
      </select>
      <button type="button" onClick={() => go(1)} disabled={stops.length === 0} className="rounded-lg border theme-border-soft p-2 text-gray-600 hover:bg-gray-50 disabled:opacity-30" aria-label="Next vendor">
        <ChevronRight className="h-4 w-4" aria-hidden="true" />
      </button>
      <span className="hidden whitespace-nowrap text-sm text-gray-500 sm:inline">
        {stop ? `${index + 1} of ${stops.length}` : `${stops.length} to go through`}
      </span>
    </div>
  );
}
