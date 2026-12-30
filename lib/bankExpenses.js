/**
 * Which expenses are paid from the main business account, for the database queries.
 *
 * Salaries and anything paid by memo leave the bank, so they belong to the Pay Tracker and never
 * come off the till's cash. The rule itself is in lib/cashEntries.js; this adds the older expenses
 * that carry only their category's id, not its name.
 */
import ExpenseCategory from "@/models/ExpenseCategory";
import { bankExpenseConditions, SALARY_CATEGORY_PATTERN } from "@/lib/cashEntries";

export async function salaryCategoryIds() {
  const categories = await ExpenseCategory.find({ name: { $regex: SALARY_CATEGORY_PATTERN, $options: "i" } }, { _id: 1 }).lean();
  return categories.map((category) => category._id);
}

const SALARY_CATEGORY = "Salary";

/** The category a salary is filed under, made the first time one is recorded. */
export async function salaryCategory() {
  const existing = await ExpenseCategory.findOne({ name: { $regex: `^${SALARY_CATEGORY}$`, $options: "i" } }).lean();
  if (existing) return existing;
  try {
    return (await ExpenseCategory.create({ name: SALARY_CATEGORY, treatment: "EXPENSE" })).toObject();
  } catch (error) {
    // Another request made it at the same moment
    if (error?.code === 11000) return ExpenseCategory.findOne({ name: SALARY_CATEGORY }).lean();
    throw error;
  }
}

/** Expenses paid from the main account: what the Pay Tracker lists. */
export async function bankPaidFilter() {
  return { $or: bankExpenseConditions(await salaryCategoryIds()) };
}

/** Expenses paid with the shop's cash: what the Expenses pages and the daily cash count. */
export async function cashPaidFilter() {
  return { $nor: bankExpenseConditions(await salaryCategoryIds()) };
}
