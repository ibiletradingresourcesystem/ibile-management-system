// pages/api/expenses/index.js
import { mongooseConnect } from "@/lib/mongodb";
import Expense from "@/models/Expense";
import ExpenseCategory from "@/models/ExpenseCategory";
import { authMiddleware, isStaff } from "@/lib/auth-middleware";
import { buildDateRangeFilter, MAX_RANGE_RECORDS, wantsEveryRecord } from "@/lib/apiRange";
import { cashPaidFilter } from "@/lib/bankExpenses";
import { isSalaryExpense, SALARY_NOT_EXPENSE_MESSAGE } from "@/lib/cashEntries";

export default async function handler(req, res) {
  const authError = authMiddleware(req, res);
  if (authError) return authError;

  if (!isStaff(req)) {
    return res.status(403).json({ error: "Insufficient permissions" });
  }

  await mongooseConnect();

  try {
    /* ---------------- GET EXPENSES ---------------- */
    if (req.method === "GET") {
      // An expense is dated by hand where it has one, otherwise by when it was entered
      const filter = buildDateRangeFilter(req.query, ["expenseDate", "createdAt"]);
      // Expenses are paid with the shop's cash. Salaries and memo payments are payouts from the
      // bank, listed in the Pay Tracker (/api/cash-entries).
      Object.assign(filter, await cashPaidFilter());
      const everyRecord = wantsEveryRecord(req.query);

      const pageNum = everyRecord ? 1 : Math.max(1, parseInt(req.query.page) || 1);
      const limit = everyRecord ? MAX_RANGE_RECORDS : Math.min(500, Math.max(1, parseInt(req.query.limit) || 50));
      const skip = (pageNum - 1) * limit;

      const [expenses, total] = await Promise.all([
        Expense.find(filter)
          .sort({ createdAt: -1 })
          .skip(skip)
          .limit(limit)
          .lean(),
        Expense.countDocuments(filter)
      ]);

      // Backfill categoryName for old entries that have category ObjectId but no categoryName
      const needsCategoryName = expenses.filter(
        (e) => !e.categoryName && (e.category || e.categoryId)
      );
      if (needsCategoryName.length > 0) {
        const catIds = [...new Set(needsCategoryName.map((e) => String(e.category || e.categoryId)))];
        const categories = await ExpenseCategory.find({ _id: { $in: catIds } }).lean();
        const catMap = {};
        for (const c of categories) catMap[String(c._id)] = c.name;

        for (const exp of expenses) {
          if (!exp.categoryName) {
            const catId = String(exp.category || exp.categoryId || "");
            exp.categoryName = catMap[catId] || "";
          }
        }
      }

      return res.status(200).json({
        success: true,
        expenses,
        total,
        page: pageNum,
        totalPages: Math.ceil(total / limit),
      });
    }

    /* ---------------- CREATE EXPENSE ---------------- */
    if (req.method === "POST") {
      const {
        title,
        amount,
        categoryId,
        categoryName,
        description,
        locationId,
        locationName,
        staffId,
        staffName,
        assetId,
        assetName,
      } = req.body;

      if (!title || !amount || !categoryName) {
        return res.status(400).json({
          success: false,
          message: "Title, amount and category name are required",
        });
      }

      if (isSalaryExpense({ title, categoryName })) {
        return res.status(400).json({ success: false, message: SALARY_NOT_EXPENSE_MESSAGE });
      }

      const expense = await Expense.create({
        title,
        amount: Number(amount),
        categoryId: categoryId || null,
        categoryName,
        description: description || "",
        locationId: locationId || null,
        locationName: locationName || "",
        staffId: staffId || null,
        staffName: staffName || "",
        assetId: assetId || null,
        assetName: assetName || "",
      });

      return res.status(201).json({
        success: true,
        expense,
      });
    }

    res.setHeader("Allow", ["GET", "POST"]);
    return res.status(405).json({ message: "Method not allowed" });
  } catch (error) {
    console.error("Expense API error:", error);
    return res.status(500).json({
      success: false,
      message: "Internal server error",
      error: process.env.NODE_ENV === 'development' ? error.message : undefined 
    });
  }
}

