/**
 * API: /api/staff/salary-payments
 *
 * POST — the salary memo was downloaded: record what it pays as payouts from the bank. They are kept
 * under the Salary category, so they reach Salary Expense in the accounts and show in the Pay
 * Tracker, and are left out of the expenses (lib/cashEntries.js). The amounts are worked out here from
 * the staff records (salary less penalties), the same figures the memo prints, never taken from the
 * page.
 *
 * One payment per person per month, not one per memo: downloading again updates it, even when the
 * staff have been regrouped onto other memos since, so nobody is counted twice.
 *
 * Body: { ids: [staff id, ...], part, of }
 */
import { isValidObjectId } from "mongoose";
import { mongooseConnect } from "@/lib/mongodb";
import Staff from "@/models/Staff";
import Expense from "@/models/Expense";
import Store from "@/models/Store";
import { authMiddleware, isStaff } from "@/lib/auth-middleware";
import { salaryCategory } from "@/lib/bankExpenses";
import { payrollRows, payrollTotal } from "@/lib/payroll";
import { isSalaryExpense, MEMO_EXPENSE_SOURCE, parseWholeMemoSourceId, SALARY_MEMO_SOURCE, salarySourceId, wholeMemoPattern } from "@/lib/cashEntries";
import { dayKeyOf } from "@/lib/tradingDay";

async function defaultBusinessLocation() {
  const store = await Store.findOne({}, { locations: 1 }).lean();
  const locations = store?.locations || [];
  return (locations.find((location) => location.isActive !== false) || locations[0])?.name || "";
}

const toKobo = (value) => Math.round(value * 100) / 100;
const sameName = (a, b) => a.trim().toLowerCase() === b.trim().toLowerCase();

/** This month's whole-memo payments, from before each person had their own, with who is on them. */
async function wholeMemoPayments(month) {
  const payments = await Expense.find(
    { sourceType: SALARY_MEMO_SOURCE, sourceId: { $regex: wholeMemoPattern(month) } },
    { sourceId: 1, expenseDate: 1 }
  ).lean();
  return payments.map((payment) => ({ ...payment, staffIds: parseWholeMemoSourceId(payment.sourceId).staffIds }));
}

/** This month's salaries typed into the Pay Tracker's Quick Entry. */
async function salariesByHand(month) {
  const [year, monthNumber] = month.split("-").map(Number);
  const typed = await Expense.find(
    {
      sourceType: MEMO_EXPENSE_SOURCE,
      expenseDate: { $gte: new Date(Date.UTC(year, monthNumber - 1, 1)), $lt: new Date(Date.UTC(year, monthNumber, 1)) },
    },
    { title: 1, categoryName: 1, paidTo: 1 }
  ).lean();
  return typed.filter((expense) => isSalaryExpense(expense));
}

export default async function handler(req, res) {
  const authError = authMiddleware(req, res);
  if (authError) return authError;
  if (!isStaff(req)) return res.status(403).json({ error: "Insufficient permissions" });
  if (req.method !== "POST") return res.status(405).json({ error: "Method not allowed" });

  const { ids, part, of } = req.body || {};
  const staffIds = [...new Set((Array.isArray(ids) ? ids : []).map(String))];
  if (staffIds.length === 0 || staffIds.length > 50 || !staffIds.every((id) => isValidObjectId(id))) {
    return res.status(400).json({ error: "This memo has no valid staff on it." });
  }
  const memoPart = Math.max(1, Number(part) || 1);
  const memoOf = Math.max(memoPart, Number(of) || 1);

  try {
    await mongooseConnect();
    const staff = await Staff.find(
      { _id: { $in: staffIds } },
      { name: 1, salary: 1, penalty: 1, accountName: 1, accountNumber: 1, bankName: 1 }
    ).lean();
    const rows = payrollRows(staff);
    const amount = toKobo(payrollTotal(rows));
    if (amount <= 0) return res.status(400).json({ error: "Nobody on this memo is due any pay." });

    const today = dayKeyOf(new Date());
    const month = today.slice(0, 7);
    const monthLabel = new Date(`${month}-15T12:00:00Z`).toLocaleDateString("en-GB", { month: "long", year: "numeric", timeZone: "UTC" });

    const [category, locationName, wholeMemos, byHand] = await Promise.all([
      salaryCategory(),
      defaultBusinessLocation(),
      wholeMemoPayments(month),
      salariesByHand(month),
    ]);

    // A whole-memo payment gives way once everyone on it has a payment of their own, on this memo
    // or an earlier one. Until then it stays, since it is the only record of the others' pay.
    let replaced = [];
    if (wholeMemos.length > 0) {
      const onWholeMemos = [...new Set(wholeMemos.flatMap((payment) => payment.staffIds))];
      const paidAlready = await Expense.distinct("sourceId", {
        sourceType: SALARY_MEMO_SOURCE,
        sourceId: { $in: onWholeMemos.map((id) => salarySourceId(month, id)) },
      });
      const covered = new Set([...paidAlready, ...staffIds.map((id) => salarySourceId(month, id))]);
      replaced = wholeMemos.filter((payment) => payment.staffIds.every((id) => covered.has(salarySourceId(month, id))));
    }
    const kept = wholeMemos.filter((payment) => !replaced.includes(payment));

    // Also recorded another way this month: said, not refused, since it may have been an advance
    const alsoPaid = rows
      .filter(
        (row) =>
          kept.some((payment) => payment.staffIds.includes(String(row._id))) ||
          byHand.some((salary) => sameName(salary.paidTo || "", row.name) || sameName(salary.title, `Salary - ${row.name}`))
      )
      .map((row) => row.name);

    const result = await Expense.bulkWrite(
      rows.map((row) => {
        const id = String(row._id);
        const firstPaid = replaced.find((payment) => payment.staffIds.includes(id))?.expenseDate;
        return {
          updateOne: {
            filter: { sourceType: SALARY_MEMO_SOURCE, sourceId: salarySourceId(month, id) },
            update: {
              $set: {
                title: `Salary - ${row.name}`,
                amount: toKobo(row.netPay),
                categoryId: category._id,
                categoryName: category.name,
                description: `Salary memo ${memoPart} of ${memoOf}, ${monthLabel}`,
                paidFrom: "bank",
                paidTo: row.name,
                accountName: row.accountName,
                accountNumber: row.accountNumber,
                bankName: row.bankName,
                staffName: req.user?.name || "",
                createdBy: req.user?.id || null,
                salaryMemo: { part: memoPart, of: memoOf, staffIds },
              },
              // The day it was first sent to the bank stays
              $setOnInsert: { expenseDate: firstPaid || new Date(`${today}T12:00:00Z`), locationName },
            },
            upsert: true,
          },
        };
      })
    );

    // Penalties recorded since now cover their whole pay, so the memo no longer pays them
    const paidIds = new Set(rows.map((row) => String(row._id)));
    const notPaid = staff.map((person) => String(person._id)).filter((id) => !paidIds.has(id));
    // After the payments are saved, so a failure part way leaves too much on record, never too little
    if (replaced.length > 0 || notPaid.length > 0) {
      await Expense.deleteMany({
        sourceType: SALARY_MEMO_SOURCE,
        $or: [{ _id: { $in: replaced.map((payment) => payment._id) } }, { sourceId: { $in: notPaid.map((id) => salarySourceId(month, id)) } }],
      });
    }

    return res.status(200).json({
      success: true,
      month,
      monthLabel,
      amount,
      recorded: result.upsertedCount,
      updated: rows.length - result.upsertedCount,
      replaced: replaced.length,
      alsoPaid,
    });
  } catch (error) {
    console.error("Salary payment failed:", error);
    return res.status(500).json({ error: "Could not record the salary payment." });
  }
}
