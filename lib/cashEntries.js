/**
 * Money that moves without a sale or a vendor order behind it.
 *
 * The Quick Entry on the payment tracker only ever knew how to pay a vendor, so
 * the money a shop actually has to account for — a customer who transferred too
 * much and has to be refunded, cash the owner takes out for an emergency, money
 * the owner puts back in — had nowhere to go but a made-up purchase order against
 * whichever vendor was nearest.
 *
 * Each purpose says which way the money runs and where it belongs in the books.
 * Nothing here touches the database, so the page and the API share one list.
 */

/** Chart of accounts codes these entries post against. */
const CASH = "1000";
const HELD_FOR_CUSTOMERS = "2400";
const PAYABLE = "2000";
const OWNER_EQUITY = "3000";
const OWNER_DRAWINGS = "3200";
const REFUND_EXPENSE = "6200";
const GENERAL_EXPENSE = "6100";
const MISCELLANEOUS = "6900";

/**
 * `counterAccount` is the side that is not cash: debited when money goes out,
 * credited when it comes in. `fallback` is used when a business has not got that
 * account in its chart.
 */
export const CASH_PURPOSES = [
  {
    key: "vendor-payment",
    direction: "out",
    label: "Vendor payment",
    hint: "Paying a vendor against an order. Recorded as an order in the Pay Tracker.",
    needsVendor: true,
  },
  {
    key: "salary",
    direction: "out",
    label: "Salary",
    hint: "Pay sent to a member of staff from the business bank account. Not an expense: it is kept here and as Salary Expense in the books, and never comes off the shop's cash.",
    recordsExpense: true,
    isSalary: true,
  },
  {
    key: "expense",
    direction: "out",
    label: "Expense paid by memo",
    hint: "A business cost sent from the bank on a transfer memo: rent, repairs, fuel and the like. Taken from Bank in the books, not from the shop's cash.",
    recordsExpense: true,
  },
  {
    key: "owner-withdrawal",
    direction: "out",
    label: "Cash taken by the owner",
    hint: "An emergency draw or cash taken for personal use. Not a business cost — it comes off what the business owes its owner.",
    counterAccount: OWNER_DRAWINGS,
    fallback: GENERAL_EXPENSE,
    defaultParty: "Owner",
  },
  {
    key: "customer-refund",
    direction: "out",
    label: "Refund to a customer",
    hint: "Money sent back to a customer — including money that reached the business by mistake.",
    counterAccount: HELD_FOR_CUSTOMERS,
    fallback: REFUND_EXPENSE,
  },
  {
    key: "other-payment",
    direction: "out",
    label: "Other payment out",
    hint: "Anything else leaving the till or the bank that is not a vendor order.",
    // "Others" are miscellaneous in the accounts
    counterAccount: MISCELLANEOUS,
    fallback: GENERAL_EXPENSE,
  },
  {
    key: "funds-received",
    direction: "in",
    label: "Funds received to hold",
    hint: "Money in that is not a sale — a customer who paid too much or paid in error. It is owed back until it is refunded.",
    counterAccount: HELD_FOR_CUSTOMERS,
    fallback: PAYABLE,
  },
  {
    key: "owner-funding",
    direction: "in",
    label: "Money put in by the owner",
    hint: "Cash the owner puts into the business.",
    counterAccount: OWNER_EQUITY,
  },
];

export const CASH_PURPOSE_KEYS = CASH_PURPOSES.map((purpose) => purpose.key);
/**
 * The purposes this module records itself. A vendor payment is an order, and an expense paid by
 * memo is an expense, not a cash entry.
 */
export const CASH_ENTRY_PURPOSES = CASH_PURPOSES.filter((purpose) => !purpose.needsVendor && !purpose.recordsExpense);

export function findPurpose(key) {
  return CASH_PURPOSES.find((purpose) => purpose.key === key) || null;
}

export function purposeLabel(key) {
  return findPurpose(key)?.label || "Cash entry";
}

/** Which way the money runs for a purpose. Out unless the purpose says otherwise. */
export function purposeDirection(key) {
  return findPurpose(key)?.direction === "in" ? "in" : "out";
}

/**
 * The two lines this entry posts: cash on one side, the purpose account on the
 * other. Money out debits the purpose and credits cash; money in does the reverse.
 */
export function cashEntryLines({ purpose, amount = 0, party = "", settlementAccount = CASH } = {}) {
  const rule = findPurpose(purpose);
  const value = Math.round((Number(amount) || 0) * 100) / 100;
  if (!rule || rule.needsVendor || rule.recordsExpense || value <= 0) return [];

  const who = party || rule.defaultParty || "";
  const description = who ? `${rule.label} — ${who}` : rule.label;

  if (rule.direction === "in") {
    return [
      { code: settlementAccount, debit: value, description },
      { code: rule.counterAccount, fallback: rule.fallback, credit: value, description },
    ];
  }
  return [
    { code: rule.counterAccount, fallback: rule.fallback, debit: value, description },
    { code: settlementAccount, credit: value, description },
  ];
}

/** Where the tracker keeps the expenses it records, on the expense itself. */
export const MEMO_EXPENSE_SOURCE = "payment-tracker";
/** Salaries paid on a downloaded salary memo (Manage Staff), also listed in the tracker. */
export const SALARY_MEMO_SOURCE = "salary-memo";
export const MEMO_EXPENSE_SOURCES = [MEMO_EXPENSE_SOURCE, SALARY_MEMO_SOURCE];
/** The expense a paid petty cash order makes: it goes with its order, so it is always cash. */
const PETTY_CASH_SOURCE = "petty-cash-transaction";

/**
 * A salary is a payout from the business bank account. An expense is paid with the shop's cash. So a
 * salary is never counted or shown as an expense, however it was recorded: on a salary memo, from
 * the Pay Tracker, or typed in with the expenses before that was stopped. One typed in is known by
 * its category, by a title that starts with the word ("Salary - March"), or by a title that has it
 * ("March salary") when the category does not say it was something else ("Transport to bank for
 * salary", under Logistics).
 */
const SALARY_WORDS = "(salary|salaries|payroll|wages?)";
export const SALARY_CATEGORY_PATTERN = `\\b${SALARY_WORDS}\\b`;
const SALARY_TITLE_PATTERN = `^\\s*(staff\\s+)?${SALARY_WORDS}\\b`;
const OTHER_COST_PATTERN =
  "(repair|maintenance|servicing|rent|lease|utilit|electric|water|internet|airtime|transport|travel|fuel|delivery|logistic|insurance|marketing|advert|branding|promotion|stock|suppl)";
const salaryCategoryTest = new RegExp(SALARY_CATEGORY_PATTERN, "i");
const salaryTitleTest = new RegExp(SALARY_TITLE_PATTERN, "i");
const otherCostTest = new RegExp(OTHER_COST_PATTERN, "i");

export const SALARY_NOT_EXPENSE_MESSAGE =
  "Salaries are paid from the business bank account, so they are not expenses. Record it in the Pay Tracker: Quick Entry, then Salary.";

/** `categoryIds` are the salary categories' ids, for older expenses that carry no category name. */
export function isSalaryExpense(expense = {}, categoryIds = []) {
  if (expense.sourceType === SALARY_MEMO_SOURCE) return true;
  if (expense.sourceType === PETTY_CASH_SOURCE) return false;
  const title = expense.title || "";
  const categoryName = expense.categoryName || "";
  if (salaryCategoryTest.test(categoryName) || salaryTitleTest.test(title)) return true;
  if (salaryCategoryTest.test(title) && !otherCostTest.test(categoryName)) return true;
  const ids = [expense.categoryId, expense.category].filter(Boolean).map(String);
  return ids.length > 0 && categoryIds.some((id) => ids.includes(String(id)));
}

/** Paid from the bank, not the shop's cash: a salary, or an expense sent on a payment memo. */
export function isBankPayout(expense = {}, categoryIds = []) {
  return expense.paidFrom === "bank" || MEMO_EXPENSE_SOURCES.includes(expense.sourceType) || isSalaryExpense(expense, categoryIds);
}

/** Expenses proper, paid in cash, and the payouts from the bank, which are not counted with them. */
export function splitBankPayouts(expenses = [], categoryIds = []) {
  const cash = [];
  const payouts = [];
  for (const expense of expenses) (isBankPayout(expense, categoryIds) ? payouts : cash).push(expense);
  return { cash, payouts };
}

/** isBankPayout as a Mongo $or list. */
export function bankExpenseConditions(categoryIds = []) {
  return [
    { paidFrom: "bank" },
    { sourceType: { $in: MEMO_EXPENSE_SOURCES } },
    {
      sourceType: { $ne: PETTY_CASH_SOURCE },
      $or: [
        { categoryName: { $regex: SALARY_CATEGORY_PATTERN, $options: "i" } },
        { title: { $regex: SALARY_TITLE_PATTERN, $options: "i" } },
        { title: { $regex: SALARY_CATEGORY_PATTERN, $options: "i" }, categoryName: { $not: { $regex: OTHER_COST_PATTERN, $options: "i" } } },
        ...(categoryIds.length ? [{ categoryId: { $in: categoryIds } }, { category: { $in: categoryIds } }] : []),
      ],
    },
  ];
}

/**
 * A salary memo payment's sourceId: "<YYYY-MM>|<staff id>". One payment per person per month, so
 * a memo downloaded again, or with its staff regrouped, updates them and counts nobody twice.
 */
export const salarySourceId = (month, staffId) => `${month}|${staffId}`;

/**
 * Before that a whole memo was one payment: "<YYYY-MM>|<part>|<of>|<staff ids, comma-separated>".
 * Those are still in the records, and are told apart by this pattern.
 */
export const wholeMemoPattern = (month) => `^${month}\\|\\d+\\|\\d+\\|`;

export function parseWholeMemoSourceId(sourceId = "") {
  const [month, part, of, ids = ""] = String(sourceId).split("|");
  return { month, part: Number(part) || 1, of: Number(of) || 1, staffIds: ids ? ids.split(",") : [] };
}

/**
 * An expense paid by memo, in the shape of a cash entry, so the tracker lists it beside the
 * others and raises its transfer memo. The expense itself stays in the expenses, where every
 * expense report reads it.
 */
export function expenseAsEntry(expense = {}, categoryIds = []) {
  return {
    _id: expense._id,
    purpose: isSalaryExpense(expense, categoryIds) ? "salary" : "expense",
    direction: "out",
    party: expense.paidTo || expense.title || "",
    title: expense.title || "",
    categoryName: expense.categoryName || "",
    amount: Math.round((Number(expense.amount) || 0) * 100) / 100,
    date: expense.expenseDate || expense.createdAt || null,
    accountName: expense.accountName || "",
    accountNumber: expense.accountNumber || "",
    bankName: expense.bankName || "",
    notes: expense.description || "",
    location: expense.locationName || "",
    createdAt: expense.createdAt,
    // A salary payment's memo is the salary memo they were paid on, not a transfer memo of its own
    memoHref: expense.sourceType === SALARY_MEMO_SOURCE ? salaryMemoHref(expense) : "",
  };
}

function salaryMemoHref({ salaryMemo, sourceId }) {
  const { part = 1, of = 1, staffIds = [] } = salaryMemo?.staffIds?.length ? salaryMemo : parseWholeMemoSourceId(sourceId);
  return staffIds.length ? `/memo/salary?ids=${encodeURIComponent(staffIds.join(","))}&part=${part}&of=${of}` : "";
}

/** A short line for a list: who, and which way it went. */
export function describeCashEntry(entry = {}) {
  const rule = findPurpose(entry.purpose);
  const label = rule?.label || "Cash entry";
  const who = entry.party || rule?.defaultParty || "";
  return who ? `${label} — ${who}` : label;
}

/**
 * A cash entry in the shape the payment tracker's table reads.
 *
 * It sits in the one list with the vendor orders rather than off in a section of
 * its own, so a refund given last month is found where last month is looked at.
 * What marks it out is how it reads: money out that bought the business nothing
 * carries a minus, and it is never counted into what was paid for value.
 */
export function cashEntryAsRow(entry = {}) {
  const rule = findPurpose(entry.purpose);
  const amount = Math.round((Number(entry.amount) || 0) * 100) / 100;
  const isMoneyIn = entry.direction === "in";
  const label = rule?.label || "Cash entry";

  return {
    kind: "cash",
    /** A salary or a cost paid by memo: money the business paid for something, unlike a refund or a draw. */
    isPayout: Boolean(rule?.recordsExpense),
    _id: entry._id,
    entry,
    date: entry.date || entry.createdAt || null,
    // The table's vendor column: who the money moved with.
    vendorName: entry.party || rule?.defaultParty || label,
    contact: entry.bankName || "",
    products: [],
    productLabel: entry.categoryName ? `${entry.title || label} (${entry.categoryName})` : entry.title || label,
    grandTotal: amount,
    paymentMade: amount,
    paymentDate: entry.date || entry.createdAt || null,
    memoHref: entry.memoHref || "",
    balance: 0,
    vendorCredit: 0,
    // Not a payment status: these are never owed, they have already moved.
    status: label,
    direction: isMoneyIn ? "in" : "out",
    purpose: entry.purpose,
    /** Positive when money came in, negative when it left and bought nothing. */
    signedAmount: isMoneyIn ? amount : -amount,
    accountName: entry.accountName || "",
    accountNumber: entry.accountNumber || "",
    bankName: entry.bankName || "",
    notes: entry.notes || "",
    location: entry.location || "",
  };
}

/** Does this row stand for value the business received? A refund or a draw does not. */
export function countsAsBusinessSpend(row = {}) {
  return row.kind !== "cash" || Boolean(row.isPayout);
}
