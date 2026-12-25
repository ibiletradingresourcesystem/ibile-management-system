/**
 * The days a dashboard period covers, and the earlier period it is compared with.
 *
 * In trading days (lib/tradingDay.js): 6am to 6am, shop time. A sale at 1am belongs to the evening
 * before it, so "today" is still that evening's day until 6am and starts from nothing after it.
 */
import { addDays, currentTradingDay, tradingDayKey } from "./tradingDay";

const monthStart = (key, back = 0) => {
  const [year, month] = key.split("-").map(Number);
  return new Date(Date.UTC(year, month - 1 - back, 1)).toISOString().slice(0, 10);
};

/** The dashboard's week starts on Sunday. */
const weekStart = (key) => addDays(key, -new Date(`${key}T00:00:00.000Z`).getUTCDay());

/**
 * @returns {{ current: {from, to}|null, previous: {from, to}|null }} first and last day of each;
 *   `current` null is every day, `previous` null is nothing to compare with
 */
export function dashboardPeriodDays(period, custom = {}, now = new Date()) {
  const today = currentTradingDay(now);
  const oneDay = (key) => ({ from: key, to: key });
  const week = weekStart(today);
  const month = (back) => ({ from: monthStart(today, back), to: addDays(monthStart(today, back - 1), -1) });
  const weekBack = (back) => ({ from: addDays(week, -7 * back), to: addDays(week, -7 * back + 6) });

  switch (period) {
    case "today":
      return { current: oneDay(today), previous: oneDay(addDays(today, -1)) };
    case "yesterday":
      return { current: oneDay(addDays(today, -1)), previous: oneDay(addDays(today, -2)) };
    case "week":
      return { current: weekBack(0), previous: weekBack(1) };
    case "lastWeek":
      return { current: weekBack(1), previous: weekBack(2) };
    case "month":
      return { current: month(0), previous: month(1) };
    case "lastMonth":
      return { current: month(1), previous: month(2) };
    case "custom":
      return { current: custom.startDate && custom.endDate ? { from: custom.startDate, to: custom.endDate } : null, previous: null };
    default:
      return { current: null, previous: null };
  }
}

/** Is this moment on one of these trading days? */
export function isOnTradingDays(value, days) {
  const key = tradingDayKey(value);
  return Boolean(key && days && key >= days.from && key <= days.to);
}
