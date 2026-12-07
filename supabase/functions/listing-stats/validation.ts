// Routes, query parsing and response shaping for the Listing Stats API.
// Ranges are checked again in SQL, which is the authority.
// No Deno imports: tests load this file in Node.

import { ApiError, validationError } from "../_shared/apiErrors.ts";

// deno-lint-ignore no-explicit-any
type Row = Record<string, any>;

export const FUNCTION_SLUG = "listing-stats";
export const DEFAULT_TZ = "Asia/Dhaka";
export const LISTING_URL_BASE = "https://www.newtolet.com/listdetails/?id=";

export const DEFAULT_DAYS = 30;
export const MAX_DAYS = 366;
export const DEFAULT_HOURS = 48;
export const MAX_HOURS = 14 * 24;
export const DEFAULT_RECENT = 20;
export const MAX_RECENT = 100;

/** The keys of every count object, in the order the docs list them. */
export const COUNT_KEYS = ["created", "pending_now", "approved", "rejected", "updated", "deactivated", "deleted", "expired"];

const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;

// ---------------------------------------------------------------------------
// Routes
// ---------------------------------------------------------------------------

export type RouteName = "summary" | "daily" | "hourly" | "recent" | "openapi";
export type Route = { name: RouteName };

const ROUTES: Record<string, RouteName> = {
  summary: "summary",
  daily: "daily",
  hourly: "hourly",
  recent: "recent",
  "openapi.json": "openapi",
};

/**
 * Resolves `GET /…/listing-stats/…` (also reached as `/api/v1/listing-stats/…`
 * through nginx). Throws ApiError 404 / 405. The API is read-only: GET is the only method.
 */
export const matchRoute = (method: string, pathname: string): Route => {
  const marker = `/${FUNCTION_SLUG}`;
  const at = pathname.lastIndexOf(marker);
  const rest = at === -1 ? pathname : pathname.slice(at + marker.length);
  const parts = rest.split("/").filter(Boolean);
  const name = parts.length === 1 ? ROUTES[parts[0]] : undefined;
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

/** The calendar date (YYYY-MM-DD) of an instant in a time zone. Throws RangeError for an unknown zone. */
const dateIn = (tz: string, instant: Date) =>
  new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" }).format(instant);

const parseTz = (params: URLSearchParams): string => {
  const tz = value(params, "tz") || DEFAULT_TZ;
  try {
    if (tz.length > 64 || !/^[A-Za-z][A-Za-z0-9_+\-/]*$/.test(tz)) throw new RangeError("bad zone");
    dateIn(tz, new Date());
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

const shiftDate = (date: string, days: number) =>
  new Date(Date.parse(`${date}T00:00:00Z`) + days * DAY_MS).toISOString().slice(0, 10);

const daysBetween = (from: string, to: string) =>
  Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / DAY_MS);

// An explicit offset is required, so a time is never read in the wrong zone.
const INSTANT_REGEX = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,6})?)?(Z|[+-]\d{2}:\d{2})$/;

const parseInstant = (raw: string, name: string): Date => {
  // "+06:00" arrives as " 06:00" when the caller did not encode the plus sign.
  const text = raw.replace(/ (\d{2}:\d{2})$/, "+$1");
  const ms = INSTANT_REGEX.test(text) ? Date.parse(text) : NaN;
  if (Number.isNaN(ms)) {
    throw validationError(`${name} must be a time with a zone, like 2026-12-31T18:00:00Z or 2026-12-31T18:00:00+06:00.`);
  }
  return new Date(ms);
};

export const parseSummaryQuery = (params: URLSearchParams) => {
  onlyKnown(params, ["tz"]);
  return { tz: parseTz(params) };
};

/** `?days=N` (ending today) or `?from=&to=`; the default is the last 30 days. Both ends are included. */
export const parseDailyQuery = (params: URLSearchParams, now = new Date()) => {
  onlyKnown(params, ["from", "to", "days", "tz"]);
  const tz = parseTz(params);
  const today = dateIn(tz, now);
  const rawFrom = value(params, "from");
  const rawTo = value(params, "to");
  const rawDays = value(params, "days");
  if (rawDays && rawFrom) throw validationError("Send days or from, not both.");

  const to = rawTo ? parseDate(rawTo, "to") : today;
  const from = rawFrom
    ? parseDate(rawFrom, "from")
    : shiftDate(to, 1 - (rawDays ? wholeNumber(rawDays, "days", 1, MAX_DAYS) : DEFAULT_DAYS));
  if (to < from) throw validationError("to must not be before from.");
  if (daysBetween(from, to) + 1 > MAX_DAYS) throw validationError(`The range may cover at most ${MAX_DAYS} days.`);
  return { from, to, tz };
};

/** `?hours=N` (ending now) or `?from=&to=`; the default is the last 48 hours. */
export const parseHourlyQuery = (params: URLSearchParams, now = new Date()) => {
  onlyKnown(params, ["from", "to", "hours", "tz"]);
  const tz = parseTz(params);
  const rawFrom = value(params, "from");
  const rawTo = value(params, "to");
  const rawHours = value(params, "hours");
  if (rawHours && rawFrom) throw validationError("Send hours or from, not both.");

  const to = rawTo ? parseInstant(rawTo, "to") : now;
  // N hours means N buckets: the hour holding `to` and the N-1 before it.
  const from = rawFrom
    ? parseInstant(rawFrom, "from")
    : new Date(to.getTime() - ((rawHours ? wholeNumber(rawHours, "hours", 1, MAX_HOURS) : DEFAULT_HOURS) - 1) * HOUR_MS);
  if (to < from) throw validationError("to must not be before from.");
  if (to.getTime() - from.getTime() > MAX_HOURS * HOUR_MS) {
    throw validationError(`The range may cover at most ${MAX_HOURS / 24} days.`);
  }
  return { from: from.toISOString(), to: to.toISOString(), tz };
};

export const parseRecentQuery = (params: URLSearchParams) => {
  onlyKnown(params, ["since", "limit"]);
  const rawSince = value(params, "since");
  const rawLimit = value(params, "limit");
  return {
    since: rawSince ? parseInstant(rawSince, "since").toISOString() : null,
    limit: rawLimit ? wholeNumber(rawLimit, "limit", 1, MAX_RECENT) : DEFAULT_RECENT,
  };
};

// ---------------------------------------------------------------------------
// Response shaping
// ---------------------------------------------------------------------------

/** Fields a listing may carry. Never add contact_number, user_id, moderation_reason or internal_note. */
export const LISTING_FIELDS = [
  "id", "number", "category", "property_type", "district", "area", "rent_bdt", "rent_negotiable", "status",
  "availability", "is_public", "is_featured", "created_at", "reviewed_at", "expires_at",
];

/** `row` is one element of the jsonb agent_listing_recent() returns. Anything not listed is dropped. */
export const serializeListing = (row: Row) => {
  const listing: Row = {};
  for (const field of LISTING_FIELDS) listing[field] = row?.[field] ?? null;
  // Only a public listing has a page a visitor can open.
  listing.url = listing.is_public === true && listing.id ? `${LISTING_URL_BASE}${encodeURIComponent(String(listing.id))}` : null;
  return listing;
};
