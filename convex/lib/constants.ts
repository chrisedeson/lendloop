import { v } from "convex/values";

// Shared by the backend (validators) and the frontend (labels, form options).

export const CATEGORIES = {
  power_tools: "Power tools",
  hand_tools: "Hand tools",
  garden: "Garden",
  kitchen: "Kitchen",
  camping: "Camping",
  cleaning: "Cleaning",
  other: "Other",
} as const;
export type Category = keyof typeof CATEGORIES;

export const CONDITIONS = {
  like_new: "Like new",
  good: "Good",
  fair: "Fair",
  worn: "Well used",
} as const;
export type Condition = keyof typeof CONDITIONS;

export const LOAN_STATUSES = [
  "requested",
  "approved",
  "declined",
  "cancelled",
  "returned",
] as const;
export type LoanStatus = (typeof LOAN_STATUSES)[number];

export const AUTOMATION_KINDS = [
  "notification_sent",
  "notification_failed",
  "notification_skipped",
  "reminder_sent",
  "reminder_skipped",
  "workflow_failed",
] as const;
export type AutomationKind = (typeof AUTOMATION_KINDS)[number];

const literals = <T extends string>(values: readonly T[]) =>
  v.union(...values.map((value) => v.literal(value)));

export const vCategory = literals(Object.keys(CATEGORIES) as Category[]);
export const vCondition = literals(Object.keys(CONDITIONS) as Condition[]);
export const vLoanStatus = literals(LOAN_STATUSES);
export const vAutomationKind = literals(AUTOMATION_KINDS);
export const vRole = v.union(v.literal("user"), v.literal("admin"));

export const LIMITS = {
  toolName: { min: 2, max: 60 },
  description: { max: 280 },
  maxLoanDays: 30,
  maxDaysAhead: 180,
} as const;
