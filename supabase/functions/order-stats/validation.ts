// Routes, query parsing and response shaping for the Order Stats API.
// Limits are checked again in SQL, which is the authority.
// No Deno imports: tests load this file in Node.

import { ApiError, validationError } from "../_shared/apiErrors.ts";

// deno-lint-ignore no-explicit-any
type Row = Record<string, any>;

export const FUNCTION_SLUG = "order-stats";
export const DEFAULT_TZ = "Asia/Dhaka";
export const DEFAULT_RECENT = 20;
export const MAX_RECENT = 100;

/** The keys of every count object, in the order the docs list them. */
export const COUNT_KEYS = [
  "orders", "paid", "paid_verified", "unpaid", "cancelled", "refunded", "from_messenger", "paid_amount_bdt",
  "verified_amount_bdt", "payments", "payments_amount_bdt",
];

export type SeriesName = "hourly" | "daily" | "weekly" | "monthly";

/** Route -> the SQL unit, the query parameter that sets how many periods, its default and its limit. */
export const SERIES: Record<SeriesName, { unit: string; param: string; fallback: number; max: number }> = {
  hourly: { unit: "hour", param: "hours", fallback: 48, max: 336 },
  daily: { unit: "day", param: "days", fallback: 30, max: 366 },
  weekly: { unit: "week", param: "weeks", fallback: 12, max: 104 },
  monthly: { unit: "month", param: "months", fallback: 12, max: 60 },
};

// ---------------------------------------------------------------------------
// Routes
// ---------------------------------------------------------------------------

export type RouteName = "summary" | SeriesName | "recent" | "openapi";
export type Route = { name: RouteName };

const ROUTES: Record<string, RouteName> = {
  summary: "summary",
  hourly: "hourly",
  daily: "daily",
  weekly: "weekly",
  monthly: "monthly",
  recent: "recent",
  "openapi.json": "openapi",
};

/**
 * Resolves `GET /…/order-stats/…` (also reached as `/api/v1/order-stats/…`
 * through nginx). Throws ApiError 404 / 405. The API is read-only: GET is the only method.
 */
export const matchRoute = (method: string, pathname: string): Route => {
  const marker = `/${FUNCTION_SLUG}`;
  const at = pathname.lastIndexOf(marker);
  const rest = at === -1 ? pathname : pathname.slice(at + marker.length);
  const parts = rest.split("/").filter(Boolean);
  const name = parts.length === 1 && Object.hasOwn(ROUTES, parts[0]) ? ROUTES[parts[0]] : undefined;
  if (!name) throw new ApiError(404, "NOT_FOUND", "Route not found");
  if (method.toUpperCase() !== "GET") {
    throw new ApiError(405, "METHOD_NOT_ALLOWED", "Method not allowed. This API is read-only: use GET.");
  }
  return { name };
};

// ---------------------------------------------------------------------------
// Query parameters
// ---------------------------------------------------------------------------

const onlyKnown = (params: URLSearchParams, known: string[]) => {
  for (const key of params.keys()) {
    if (!known.includes(key)) {
      throw validationError(`${key} is not a known parameter. Allowed: ${known.join(", ")}.`);
    }
  }
};

const value = (params: URLSearchParams, key: string) => (params.get(key) || "").trim();

const wholeNumber = (raw: string, name: string, min: number, max: number) => {
  if (!/^\d{1,6}$/.test(raw) || Number(raw) < min || Number(raw) > max) {
    throw validationError(`${name} must be a whole number between ${min} and ${max}.`);
  }
  return Number(raw);
};

const parseTz = (params: URLSearchParams): string => {
  const tz = value(params, "tz") || DEFAULT_TZ;
  try {
    if (tz.length > 64 || !/^[A-Za-z][A-Za-z0-9_+\-/]*$/.test(tz)) throw new RangeError("bad zone");
    // Throws RangeError for a zone the runtime does not know.
    new Intl.DateTimeFormat("en-CA", { timeZone: tz }).format(new Date());
  } catch {
    throw validationError("tz is not a known time zone (for example Asia/Dhaka or UTC).");
  }
  return tz;
};

const parseDate = (raw: string, name: string): string => {
  const ms = /^\d{4}-\d{2}-\d{2}$/.test(raw) ? Date.parse(`${raw}T00:00:00Z`) : NaN;
  // The round trip rejects dates such as 2026-02-31.
  if (Number.isNaN(ms) || new Date(ms).toISOString().slice(0, 10) !== raw) {
    throw validationError(`${name} must be a date like 2026-12-31.`);
  }
  return raw;
};

export const parseSummaryQuery = (params: URLSearchParams) => {
  onlyKnown(params, ["tz"]);
  return { tz: parseTz(params) };
};

/**
 * `?hours=` / `?days=` / `?weeks=` / `?months=` sets how many periods come back,
 * ending with the current one, or with the one holding `?until=YYYY-MM-DD`.
 */
export const parseSeriesQuery = (name: SeriesName, params: URLSearchParams) => {
  const spec = SERIES[name];
  onlyKnown(params, [spec.param, "until", "tz"]);
  const rawCount = value(params, spec.param);
  const rawUntil = value(params, "until");
  return {
    unit: spec.unit,
    count: rawCount ? wholeNumber(rawCount, spec.param, 1, spec.max) : spec.fallback,
    until: rawUntil ? parseDate(rawUntil, "until") : null,
    tz: parseTz(params),
  };
};

export const parseRecentQuery = (params: URLSearchParams) => {
  onlyKnown(params, ["limit"]);
  const rawLimit = value(params, "limit");
  return { limit: rawLimit ? wholeNumber(rawLimit, "limit", 1, MAX_RECENT) : DEFAULT_RECENT };
};

// ---------------------------------------------------------------------------
// Response shaping
// ---------------------------------------------------------------------------

/** Fields an order may carry. Never add a customer name, phone, Facebook detail, note or preferences text. */
export const ORDER_FIELDS = [
  "id", "order_no", "status", "paid", "paid_verified", "refunded", "cost_bdt", "paid_amount_bdt", "source", "category",
  "division", "district", "area", "rooms", "max_budget_bdt", "created_at", "paid_at",
];

/** `row` is one element of the jsonb agent_order_recent() returns. Anything not listed is dropped. */
export const serializeOrder = (row: Row) => {
  const order: Row = {};
  for (const field of ORDER_FIELDS) order[field] = row?.[field] ?? null;
  return order;
};
