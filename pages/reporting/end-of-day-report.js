"use client";

import Layout from "@/components/Layout";
import { formatCurrency, formatNumber } from "@/lib/format";
import { tenderReconciliation } from "@/lib/endOfDayCash";
import { dayKeyOf, formatDayKey, tradingDayKey, TRADING_DAY_START_HOUR } from "@/lib/tradingDay";
import { parseCustomRange } from "@/lib/dateFilter";
import ReportTimeRange from "@/components/ReportTimeRange";
import { Loader } from "@/components/ui";
import useProgress from "@/lib/useProgress";
import { Fragment, useState, useEffect, useRef } from "react";
import Link from "next/link";
import { Line, Bar, Pie } from "react-chartjs-2";
import {
  Chart as ChartJS,
  CategoryScale,
  LinearScale,
  PointElement,
  LineElement,
  BarElement,
  ArcElement,
  Title,
  Tooltip,
  Legend,
  Filler,
} from "chart.js";

ChartJS.register(
  CategoryScale,
  LinearScale,
  PointElement,
  LineElement,
  BarElement,
  ArcElement,
  Title,
  Tooltip,
  Legend,
  Filler
);

/** The periods the end-of-day API knows, in the order they are listed; "Pick dates…" comes after. */
const EOD_PERIODS = [
  ["today", "Today"],
  ["yesterday", "Yesterday"],
  ["day", "Last Day"],
  ["week", "Last 7 Days"],
  ["thisWeek", "This Week"],
  ["month", "Last Month"],
  ["thisMonth", "This Month"],
  ["year", "Last Year"],
  ["thisYear", "This Year"],
];

export default function EndOfDayReporting() {
  const [summary, setSummary] = useState(null);
  const [reports, setReports] = useState([]);
  const [loading, setLoading] = useState(true);
  const { progress, start, onFetch, onProcess, complete } = useProgress();
  const [period, setPeriod] = useState("thisMonth");
  const [selectedLocation, setSelectedLocation] = useState("All");
  const [locations, setLocations] = useState([]);
  const [expandedReportId, setExpandedReportId] = useState(null);
  // The reports list scrolls inside its card; the open report is brought to its top and focused
  const listRef = useRef(null);

  useEffect(() => {
    fetchLocations();
  }, []);

  useEffect(() => {
    fetchData();
  }, [period, selectedLocation]);

  // The report being looked at: brought to the top of the list, just under its header, and focused
  useEffect(() => {
    if (expandedReportId === null) return;
    const container = listRef.current;
    const row = container?.querySelector(`[data-report-row="${CSS.escape(String(expandedReportId))}"]`);
    if (!container || !row) return;
    // The list first, whole on screen (it is never taller than two thirds of it), then the report
    // to the top of the list
    container.scrollIntoView({ block: "nearest", behavior: "smooth" });
    const headerHeight = container.querySelector("thead")?.offsetHeight || 0;
    const offset = row.getBoundingClientRect().top - container.getBoundingClientRect().top - headerHeight;
    container.scrollBy({ top: offset, behavior: "smooth" });
    row.focus({ preventScroll: true });
  }, [expandedReportId]);

  async function fetchLocations() {
    try {
      const res = await fetch("/api/setup/get");
      const data = await res.json();
      const locationsList = (data?.store?.locations || []).map((loc) => ({
        id: String(loc._id),
        name: loc.name,
      }));
      setLocations(locationsList);
    } catch (err) {
      console.error("Error fetching locations:", err);
    }
  }

  async function fetchData() {
    try {
      setLoading(true);
      start();
      const locationId = selectedLocation !== "All" ? selectedLocation : "";
      const locationParam = locationId ? `&locationId=${locationId}` : "";
      // Days picked by hand go as from/to; anything else as the period it names
      const picked = parseCustomRange(period);
      const periodParam = picked ? `from=${picked.from}&to=${picked.to}` : `period=${period}`;
      onFetch();
      setExpandedReportId(null);
      const res = await fetch(`/api/reporting/end-of-day-summary?${periodParam}${locationParam}`);
      const data = await res.json();

      onProcess();
      if (data.success) {
        setSummary(data.summary);
        const reportsList = data.reports || [];
        setReports(reportsList);
      } else {
        console.error(" API Error:", data.message);
      }
    } catch (err) {
      console.error(" Error fetching EOD data:", err);
    } finally {
      complete();
      setLoading(false);
    }
  }

  if (loading) {
    return (
      <Layout>
        <div className="min-h-screen flex items-center justify-center">
          <Loader size="lg" text="Loading end of day report..." progress={progress} />
        </div>
      </Layout>
    );
  }

  if (!summary) {
    return (
      <Layout>
        <div className="p-6">
          <div className="bg-yellow-50 border border-yellow-200 rounded-lg p-4">
            <p className="text-yellow-800">No end-of-day reports available for this period.</p>
          </div>
        </div>
      </Layout>
    );
  }

  // The trading days the list covers, for its heading
  const firstDay = summary.dateRange?.from ? tradingDayKey(summary.dateRange.from) : null;
  const lastDay = summary.dateRange?.to ? tradingDayKey(new Date(new Date(summary.dateRange.to).getTime() - 1)) : null;
  const rangeLabel = firstDay && lastDay
    ? firstDay === lastDay ? formatDayKey(firstDay) : `${formatDayKey(firstDay)} – ${formatDayKey(lastDay)}`
    : "";

  // Arrow keys move to the next or previous report and open it; Enter or Space opens and closes
  const openReport = (key) => setExpandedReportId((current) => (current === key ? null : key));
  const onReportKey = (event, index, key) => {
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      openReport(key);
    } else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      const next = reports[index + (event.key === "ArrowDown" ? 1 : -1)];
      if (next) setExpandedReportId(next._id || index + (event.key === "ArrowDown" ? 1 : -1));
    } else if (event.key === "Escape") {
      setExpandedReportId(null);
    }
  };

  // Prepare chart data
  const dailyData = summary.dailyData || [];
  const lineChartData = {
    labels: dailyData.map((d) => d.date),
    datasets: [
      {
        label: "Daily Sales ()",
        data: dailyData.map((d) => d.sales),
        borderColor: "#06B6D4",
        backgroundColor: "rgba(6, 182, 212, 0.1)",
        fill: true,
        tension: 0.3,
      },
      {
        label: "Daily Transactions",
        data: dailyData.map((d) => d.transactions),
        borderColor: "#EC4899",
        backgroundColor: "rgba(236, 72, 153, 0.1)",
        fill: false,
        yAxisID: "y1",
        tension: 0.3,
      },
    ],
  };

  const barChartData = {
    labels: summary.byLocation.map((l) => l.location),
    datasets: [
      {
        label: "Sales by Location ()",
        data: summary.byLocation.map((l) => l.totalSales),
        backgroundColor: "#06B6D4",
      },
      {
        label: "Transactions by Location",
        data: summary.byLocation.map((l) => l.transactions),
        backgroundColor: "#8B5CF6",
      },
    ],
  };

  const tenderData = {
    labels: Object.keys(summary.tenderBreakdown || {}),
    datasets: [
      {
        label: "Tender Breakdown",
        data: Object.values(summary.tenderBreakdown || {}),
        backgroundColor: [
          "#06B6D4",
          "#EC4899",
          "#8B5CF6",
          "#F59E0B",
          "#10B981",
          "#EF4444",
        ],
      },
    ],
  };

  return (
    <Layout>
      {
        <div className="page-container">
        <div className="page-content">
          {/* Header */}
          <div className="page-header">
            <h1 className="page-title">End of Day Reports</h1>
            <Link
              href="/reporting"
              className="btn-action-secondary"
            >
               Back to Reporting
            </Link>
          </div>

          {/* Filters */}
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4 mb-4 md:mb-6">
            <div className="form-group">
              <ReportTimeRange
                label="Period"
                value={period}
                onChange={setPeriod}
                periods={EOD_PERIODS}
                hint={(
                  <p className="text-xs text-gray-500 mt-1">
                    Pick dates for one day (both the same) or a range. Days run {TRADING_DAY_START_HOUR}am to {TRADING_DAY_START_HOUR}am: a till closed before {TRADING_DAY_START_HOUR}am counts for the day before.
                  </p>
                )}
              />
            </div>

            <div className="form-group">
              <label className="form-label">Location</label>
              <select
                value={selectedLocation}
                onChange={(e) => setSelectedLocation(e.target.value)}
                className="form-select"
              >
                <option value="All">All Locations</option>
                {locations.map((loc) => (
                  <option key={loc.id} value={loc.id}>
                    {loc.name}
                  </option>
                ))}
              </select>
            </div>
          </div>

          {/* Summary Cards */}
          <div className="grid grid-cols-2 md:grid-cols-4 gap-3 md:gap-4 mb-4 md:mb-6">
            <SummaryCard
              title="Total Reports"
              value={formatNumber(summary.totals.reports)}
              icon=""
            />
            <SummaryCard
              title="Total Sales"
              value={`${summary.totals.sales.toLocaleString("en-NG", {
                maximumFractionDigits: 0,
              })}`}
              icon=""
            />
            <SummaryCard
              title="Total Transactions"
              value={formatNumber(summary.totals.transactions)}
              icon=""
            />
            <SummaryCard
              title="Reconciled Tills"
              value={formatNumber(summary.status.reconciled)}
              subtext={`${summary.status.varianceNoted} with variance`}
              icon=""
            />
          </div>

          {/* Charts Grid */}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4 md:gap-6 mb-4 md:mb-6">
            {/* Daily Sales Trend */}
            <div className="content-card">
              <h2 className="text-lg font-semibold text-gray-900 mb-4">Sales Trend</h2>
              <Line
                data={lineChartData}
                options={{
                  responsive: true,
                  interaction: { mode: "index", intersect: false },
                  scales: {
                    y: { title: { display: true, text: "Sales ()" } },
                    y1: {
                      type: "linear",
                      position: "right",
                      title: { display: true, text: "Transactions" },
                    },
                  },
                }}
              />
            </div>

            {/* Tender Breakdown */}
            <div className="content-card">
              <h2 className="text-lg font-semibold text-gray-900 mb-4">Tender Breakdown</h2>
              <Pie
                data={tenderData}
                options={{
                  responsive: true,
                  plugins: {
                    legend: { position: "bottom" },
                  },
                }}
              />
            </div>
          </div>

          {/* By Location & Staff */}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4 md:gap-6 mb-4 md:mb-6">
            {/* Sales by Location */}
            <div className="content-card">
              <h2 className="text-lg font-semibold text-gray-900 mb-4">Sales by Location</h2>
              <Bar
                data={barChartData}
                options={{
                  responsive: true,
                  scales: {
                    y: { beginAtZero: true },
                  },
                }}
              />
            </div>

            {/* Till reports, by whoever closed them */}
            <div className="content-card">
              <div className="mb-4">
                <h2 className="text-lg font-semibold text-gray-900">Till Reports by Staff</h2>
                <p className="text-xs text-gray-500">Who opened and closed the till — not necessarily who made the sales</p>
              </div>
                <div className="space-y-3 max-h-96 overflow-y-auto">
                {(summary.byStaff || [])
                  .sort((a, b) => b.totalSales - a.totalSales)
                  .slice(0, 10)
                  .map((staff, idx) => (
                    <div key={idx} className="flex justify-between items-center p-3 bg-gray-50 rounded-lg">
                      <div>
                        <p className="font-medium text-gray-900">{staff.staff}</p>
                        <p className="text-sm text-gray-600">
                          {staff.reports} reports  {staff.transactions} transactions
                        </p>
                      </div>
                      <div className="text-right">
                        <p className="font-semibold theme-accent-text">
                          {staff.totalSales.toLocaleString("en-NG", {
                            maximumFractionDigits: 0,
                          })}
                        </p>
                        <p
                          className={`text-sm font-medium ${
                            staff.variance >= 0 ? "text-emerald-600" : "text-red-600"
                          }`}
                        >
                          Variance: {staff.variance.toLocaleString()}
                        </p>
                      </div>
                    </div>
                  ))}
              </div>
            </div>
          </div>

          {/* Who actually sold: a till is opened by one person and sold on by several */}
          <div className="content-card mb-4 md:mb-6">
            <div className="mb-4">
              <h2 className="text-lg font-semibold text-gray-900">Sales by Staff</h2>
              <p className="text-xs text-gray-500">
                Every completed sale in this period, credited to the staff member who rang it up
              </p>
            </div>
            {(summary.bySeller || []).length === 0 ? (
              <p className="text-sm text-gray-500 py-6 text-center">No sales recorded for this period.</p>
            ) : (
              <div className="data-table-container">
                <table className="data-table">
                  <thead>
                    <tr>
                      <th>Staff</th>
                      <th className="text-right">Transactions</th>
                      <th className="text-right">Sales</th>
                      <th className="text-right">Average sale</th>
                      <th className="text-right">Days sold</th>
                      <th>Locations</th>
                    </tr>
                  </thead>
                  <tbody>
                    {(summary.bySeller || []).map((seller) => (
                      <tr key={seller.staff}>
                        <td className="font-medium text-gray-900 whitespace-nowrap">{seller.staff}</td>
                        <td className="text-right">{formatNumber(seller.transactions)}</td>
                        <td className="text-right font-medium">
                          {seller.totalSales.toLocaleString("en-NG", { maximumFractionDigits: 0 })}
                        </td>
                        <td className="text-right text-gray-600">
                          {(seller.transactions > 0 ? seller.totalSales / seller.transactions : 0).toLocaleString("en-NG", {
                            maximumFractionDigits: 0,
                          })}
                        </td>
                        <td className="text-right text-gray-600">{seller.days}</td>
                        <td className="text-gray-600 text-sm">{(seller.locations || []).join(", ") || "—"}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>

          {/* Every report for the period, scrolling inside the card rather than stretching it */}
          <div className="content-card">
            <div className="mb-4 flex flex-wrap items-baseline justify-between gap-2">
              <h2 className="text-lg font-semibold text-gray-900">
                Reports <span className="text-sm font-normal text-gray-500" data-report-count>({reports.length})</span>
              </h2>
              {rangeLabel && <p className="text-sm text-gray-500" data-report-range>{rangeLabel}</p>}
            </div>
            <div ref={listRef} className="data-table-container max-h-[65vh] overflow-y-auto overscroll-contain" data-report-list>
              <table className="data-table min-w-[900px]">
                <thead className="sticky top-0 z-[5] bg-white">
                  <tr>
                    <th className="whitespace-nowrap">Trading day</th>
                    <th className="whitespace-nowrap">Location</th>
                    <th className="whitespace-nowrap">Staff</th>
                    <th className="text-right" title="What the sales on this till took">Expected</th>
                    <th className="text-right" title="What was counted at close">Counted</th>
                    <th className="text-right">Over / short</th>
                    <th className="text-right">Transactions</th>
                    <th className="text-center">Status</th>
                  </tr>
                </thead>
                <tbody>
                  {reports.length === 0 ? (
                    <tr>
                      <td colSpan={8} className="px-4 py-12 text-center text-gray-500">
                        <p className="text-lg font-medium">No reports found</p>
                        <p className="text-sm mt-1">Try adjusting your period or location filter</p>
                      </td>
                    </tr>
                  ) : reports.map((report, idx) => {
                    const reportKey = report._id || idx;
                    const reportVariance = Number(report.variance || 0);
                    const reportStatus = Math.abs(reportVariance) < 1 ? "RECONCILED" : "VARIANCE_NOTED";
                    const isOpen = expandedReportId === reportKey;

                    return (
                    <Fragment key={reportKey}>
                      <tr
                        data-report-row={String(reportKey)}
                        tabIndex={0}
                        aria-expanded={isOpen}
                        onClick={() => openReport(reportKey)}
                        onKeyDown={(event) => onReportKey(event, idx, reportKey)}
                        className={`cursor-pointer transition outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-sky-300 ${
                          isOpen
                            ? "bg-sky-50 font-medium ring-2 ring-inset ring-sky-400"
                            : reportStatus === "VARIANCE_NOTED"
                              ? "bg-yellow-50 hover:bg-yellow-100"
                              : "hover:bg-gray-50"
                        }`}
                      >
                        <td className="whitespace-nowrap">
                          {report.tradingDay
                            ? formatDayKey(report.tradingDay, { weekday: true })
                            : new Date(report.closedAt).toLocaleDateString()}
                          {/* Closed after midnight: say when, so the day it is listed under makes sense */}
                          {report.tradingDay && dayKeyOf(report.closedAt) !== report.tradingDay && (
                            <span className="block text-xs text-gray-500">
                              closed{" "}
                              {new Date(report.closedAt).toLocaleString("en-GB", {
                                day: "2-digit",
                                month: "2-digit",
                                hour: "2-digit",
                                minute: "2-digit",
                                timeZone: "Africa/Lagos",
                              })}
                            </span>
                          )}
                        </td>
                        <td className="whitespace-nowrap">
                          {report.locationName || "Unknown"}
                        </td>
                        <td className="whitespace-nowrap">{report.staffName || "N/A"}</td>
                        <td className="text-right font-medium tabular-nums">
                          {money(report.expectedTakings ?? report.totalSales)}
                        </td>
                        <td className="text-right tabular-nums">{money(report.physicalCount)}</td>
                        <td className="text-right whitespace-nowrap tabular-nums">
                          <Difference value={reportVariance} />
                        </td>
                        <td className="text-right">
                          {formatNumber(report.transactionCount || 0)}
                        </td>
                        <td className="text-center">
                          <span
                            className={`px-2 py-1 rounded-full text-xs font-medium ${
                              reportStatus === "RECONCILED"
                                ? "bg-emerald-100 text-emerald-800"
                                : "bg-yellow-100 text-yellow-800"
                            }`}
                          >
                            {reportStatus === "RECONCILED" ? "Reconciled" : "Variance"}
                          </span>
                        </td>
                      </tr>
                      {isOpen && (
                        <tr className="bg-sky-50/70" data-report-detail>
                          <td colSpan={8} className="px-6 py-4 border-l-4 border-sky-400">
                            <div className="grid grid-cols-1 md:grid-cols-3 gap-4 bg-white rounded-lg p-4 border border-gray-200 shadow-sm">
                              {/* The session: when, who, and the float that stays in the drawer */}
                              <div className="md:col-span-3 grid grid-cols-2 md:grid-cols-4 gap-3 text-sm">
                                <SessionFact label="Opened" value={report.openedAt ? new Date(report.openedAt).toLocaleString("en-GB", { timeZone: "Africa/Lagos" }) : "—"} />
                                <SessionFact label="Closed" value={report.closedAt ? new Date(report.closedAt).toLocaleString("en-GB", { timeZone: "Africa/Lagos" }) : "—"} />
                                {/* staffName is who opened the till; the closer is recorded separately */}
                                <SessionFact label="Closed by" value={report.closedByStaffName || "Not recorded"} />
                                <SessionFact
                                  label="Opening float"
                                  value={money(report.openingBalance)}
                                  note="Stays in the drawer; not part of the count"
                                />
                              </div>

                              {/* Each payment method: what the sales took against what was counted */}
                              <div className="md:col-span-3">
                                <TillReconciliation report={report} />
                              </div>

                              {/* Who sold during this till session */}
                              <div className="md:col-span-3">
                                <h4 className="font-semibold text-gray-800 mb-2">
                                  Sold By {report.sellerCount > 0 ? `(${report.sellerCount})` : ""}
                                </h4>
                                {report.sellers?.length > 0 ? (
                                  <div className="flex flex-wrap gap-2">
                                    {report.sellers.map((seller) => (
                                      <span
                                        key={seller.staff}
                                        className="inline-flex items-center gap-2 border border-gray-200 bg-gray-50 px-3 py-1.5 rounded-lg text-sm"
                                      >
                                        <span className="font-medium text-gray-800">{seller.staff}</span>
                                        <span className="text-gray-500">
                                          {formatNumber(seller.transactions)} sale{seller.transactions === 1 ? "" : "s"}
                                        </span>
                                        <span className="font-semibold text-gray-900">
                                          {seller.totalSales.toLocaleString("en-NG", { maximumFractionDigits: 0 })}
                                        </span>
                                      </span>
                                    ))}
                                  </div>
                                ) : (
                                  <p className="text-sm text-gray-400">
                                    No sales matched to this till session — the till was opened by {report.staffName || "N/A"}.
                                  </p>
                                )}
                              </div>

                              {/* Notes */}
                              {report.closingNotes && (
                                <div className="md:col-span-3">
                                  <h4 className="font-semibold text-gray-800 mb-2">Closing Notes</h4>
                                  <p className="text-sm text-gray-600 bg-gray-50 p-2 rounded">{report.closingNotes}</p>
                                </div>
                              )}
                            </div>
                          </td>
                        </tr>
                      )}
                    </Fragment>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      </div>
      }
    </Layout>
  );
}

const money = (value) => formatCurrency(Number(value) || 0, { maximumFractionDigits: 0 });

/** Counted − expected, said plainly: over, short or exact. */
function Difference({ value }) {
  if (value === null || value === undefined) return <span className="text-gray-400">—</span>;
  if (Math.abs(value) < 1) return <span className="font-medium text-emerald-700">Exact</span>;
  return value > 0 ? (
    <span className="font-semibold text-amber-700">+{money(value)} over</span>
  ) : (
    <span className="font-semibold text-red-600">−{money(-value)} short</span>
  );
}

function SessionFact({ label, value, note }) {
  return (
    <div className="rounded-lg bg-gray-50 px-3 py-2">
      <p className="text-xs text-gray-500">{label}</p>
      <p className="font-medium text-gray-900">{value}</p>
      {note && <p className="text-[11px] text-gray-400">{note}</p>}
    </div>
  );
}

/**
 * A till's takings, payment method by payment method: what the sales put on each (expected)
 * against what staff counted on it at close, and the difference.
 */
function TillReconciliation({ report }) {
  const { rows, perTender, totals, mixUp, float } = tenderReconciliation(report);
  const notEntered = perTender ? rows.filter((row) => row.counted === null && row.expected > 0) : [];
  const cashRow = rows.find((row) => row.tender.toUpperCase() === "CASH");

  return (
    <div>
      <h4 className="font-semibold text-gray-800">Takings: expected against counted</h4>
      <p className="mb-2 text-xs text-gray-500">
        Expected is what this till&apos;s sales took on each payment method. Counted is what was counted or entered at close.
      </p>
      {rows.length === 0 ? (
        <p className="text-sm text-gray-400">No payment breakdown on this report.</p>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full min-w-[520px] text-sm">
            <thead>
              <tr className="border-b border-gray-200 text-xs uppercase tracking-wide text-gray-500">
                <th className="py-2 pr-3 text-left font-medium">Payment method</th>
                <th className="py-2 px-3 text-right font-medium">Expected</th>
                <th className="py-2 px-3 text-right font-medium">Counted</th>
                <th className="py-2 pl-3 text-right font-medium">Difference</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => (
                <tr key={row.tender} className="border-b border-gray-100">
                  <td className="py-2 pr-3 font-medium text-gray-800">{row.tender}</td>
                  <td className="py-2 px-3 text-right tabular-nums">{money(row.expected)}</td>
                  <td className="py-2 px-3 text-right tabular-nums">
                    {row.counted === null ? (
                      <span className="text-gray-400">{perTender ? "Not entered" : "—"}</span>
                    ) : (
                      money(row.counted)
                    )}
                  </td>
                  <td className="py-2 pl-3 text-right tabular-nums">
                    <Difference value={row.difference} />
                  </td>
                </tr>
              ))}
            </tbody>
            <tfoot>
              <tr className="bg-gray-50 font-semibold text-gray-900">
                <td className="py-2 pr-3 pl-2">Total takings</td>
                <td className="py-2 px-3 text-right tabular-nums">{money(totals.expected)}</td>
                <td className="py-2 px-3 text-right tabular-nums">{money(totals.counted)}</td>
                <td className="py-2 pl-3 pr-2 text-right tabular-nums">
                  <Difference value={totals.difference} />
                </td>
              </tr>
            </tfoot>
          </table>
        </div>
      )}

      <div className="mt-3 space-y-2 text-sm">
        {mixUp && (
          <p className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-amber-900">
            <strong>{mixUp.over}</strong> is {money(mixUp.overBy)} over and <strong>{mixUp.short}</strong> is{" "}
            {money(mixUp.shortBy)} short — nearly the same amount. That usually means some sales were recorded as{" "}
            {mixUp.short} but paid with {mixUp.over}. Taken together the till is{" "}
            {Math.abs(totals.difference) < 1
              ? "exact"
              : `${money(Math.abs(totals.difference))} ${totals.difference > 0 ? "over" : "short"}`}
            .
          </p>
        )}
        {notEntered.length > 0 && (
          <p className="text-gray-600">
            Nothing was entered for {notEntered.map((row) => row.tender).join(", ")} at close, so the total counts{" "}
            {notEntered.length === 1 ? "it" : "them"} as nothing.
          </p>
        )}
        {!perTender && rows.length > 0 && (
          <p className="text-gray-600">
            This till was closed with one counted total, not a count for each payment method, so only the total can be compared.
          </p>
        )}
        {cashRow && (
          <p className="text-gray-600">
            Cash that should be in the drawer at close: {money(float + cashRow.expected)}
            <span className="text-gray-400"> (float {money(float)} + cash sales {money(cashRow.expected)})</span>
          </p>
        )}
      </div>
    </div>
  );
}

function SummaryCard({ title, value, subtext, icon }) {
  return (
    <div className="stat-card border-l-4 theme-border-left-accent">
      <div className="flex items-center justify-between">
        <div>
          <p className="stat-card-label">{title}</p>
          <p className="stat-card-value">{value}</p>
          {subtext && <p className="text-xs text-gray-500 mt-1">{subtext}</p>}
        </div>
        <p className="text-3xl md:text-4xl opacity-40">{icon}</p>
      </div>
    </div>
  );
}
