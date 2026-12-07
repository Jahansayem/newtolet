// Request validation and response shaping for the Order Home API: the option
// lists, the mapping from the public JSON to the flat payload
// agent_create_home_order() takes, the route table and the order object the API
// returns. Value rules are enforced again in SQL, which is the authority.
// No Deno imports: tests load this file in Node.

import { ApiError, validationError } from "../_shared/apiErrors.ts";

type Json = Record<string, unknown>;
// deno-lint-ignore no-explicit-any
type Row = Record<string, any>;

export const FUNCTION_SLUG = "order-home";
export const MAX_BODY_BYTES = 64 * 1024;
export const PAY_URL_BASE = "https://www.newtolet.com/pay/?c=";

// The same values the /orderhome form offers (src/Component/Navber/CreateOrderForm.jsx
// and src/utils/bangladeshLocations.js). tests/orderHomeApi.test.mjs keeps them in step.
export const DIVISIONS = ["Barishal", "Chattogram", "Dhaka", "Khulna", "Mymensingh", "Rajshahi", "Rangpur", "Sylhet"];
export const CATEGORIES = ["Family", "Bachelor", "Office", "Sublet", "Hostel", "Shop", "Warehouse", "Factory"];
export const GENDERS = ["Any", "Male", "Female"];
export const BATH_ROOMS = ["1", "2", "3", "4", "5+"];
const BINARY = ["Required", "Not Required", "No Preference"];

/** Public preference name -> [payload key for SQL, key in the stored preferences JSON, allowed values]. */
export const PREFERENCES: Record<string, { payload: string; stored: string; values: string[] }> = {
  kitchen: { payload: "kitchen_facility", stored: "kitchenFacility", values: ["Attached", "Shared", "No Preference"] },
  gas: { payload: "gas_facility", stored: "gasFacility", values: ["Pipeline", "Cylinder", "No Preference"] },
  living_space: { payload: "living_space", stored: "livingSpace", values: ["Separate", "Shared", "No Preference"] },
  room_sharing: { payload: "room_sharing", stored: "roomSharing", values: ["Private", "Shared", "No Preference"] },
  floor: {
    payload: "floor_preference",
    stored: "floorPreference",
    values: ["Ground Floor", "Lower Floor", "Middle Floor", "Upper Floor", "No Preference"],
  },
  lift: { payload: "lift_facility", stored: "liftFacility", values: BINARY },
  parking: { payload: "parking_facility", stored: "parkingFacility", values: BINARY },
};

export const ORDER_STATUSES = ["pending_payment", "pending", "confirmed", "completed", "cancelled"];

/** What `GET /options` returns (the service fee is added from the database). */
export const options = () => ({
  divisions: DIVISIONS,
  categories: CATEGORIES,
  genders: GENDERS,
  rooms: { min: 1, max: 50 },
  bathrooms: { min: 1, max: 50, note: "5 or more is stored as 5+" },
  preferences: Object.fromEntries(Object.entries(PREFERENCES).map(([name, spec]) => [name, spec.values])),
  statuses: ORDER_STATUSES,
});

/** Fields the server owns. Sending one is an error, not something to ignore silently. */
const SERVER_OWNED = new Set([
  "id", "order_no", "status", "paid", "cost", "cost_bdt", "price", "amount", "amount_bdt", "service_charge_bdt",
  "package", "user_id", "source", "created_by", "created_by_label", "created_at", "updated_at", "payment_link",
  "payment_status", "bkash_number", "nagad_number",
]);

const TOP_LEVEL = new Set([
  "customer", "location", "extra_locations", "category", "gender", "rooms", "bathrooms", "move_in_date",
  "max_budget", "preferences", "notes", "confirm_duplicate",
]);
const CUSTOMER_KEYS: Record<string, string> = {
  name: "customer_name",
  phone: "customer_phone",
  facebook_name: "facebook_name",
  facebook_thread_url: "facebook_thread_url",
};
const LOCATION_KEYS = ["division", "district", "area"];

const isObject = (value: unknown): value is Json =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const fieldError = (path: string) =>
  SERVER_OWNED.has(path.split(".").pop() || "")
    ? `${path} is set by the server and cannot be sent`
    : `${path} is not a known field`;

const pick = (value: unknown, allowed: string[]) =>
  typeof value === "string" ? allowed.find((entry) => entry.toLowerCase() === value.trim().toLowerCase()) || null : null;

const text = (value: unknown, path: string, errors: string[], required = false): string | null => {
  if (value === undefined || value === null || (typeof value === "string" && !value.trim())) {
    if (required) errors.push(`${path} is required`);
    return null;
  }
  if (typeof value !== "string") {
    errors.push(`${path} must be text`);
    return null;
  }
  return value.trim();
};

const choice = (value: unknown, path: string, allowed: string[], errors: string[], required = false): string | null => {
  const raw = text(value, path, errors, required);
  if (raw === null) return null;
  const match = pick(raw, allowed);
  if (!match) errors.push(`${path} must be one of: ${allowed.join(", ")}`);
  return match;
};

const wholeNumber = (value: unknown, path: string, min: number, max: number, errors: string[], required = false): number | null => {
  if (value === undefined || value === null) {
    if (required) errors.push(`${path} is required`);
    return null;
  }
  if (typeof value !== "number" || !Number.isInteger(value) || value < min || value > max) {
    errors.push(`${path} must be a whole number between ${min} and ${max}`);
    return null;
  }
  return value;
};

export const normalizePhone = (value: string): string | null => {
  const digits = value.replace(/[\s\-()]/g, "").replace(/^\+?88/, "");
  return /^01[3-9]\d{8}$/.test(digits) ? digits : null;
};

const PHONE_MESSAGE = "must be a Bangladeshi mobile number (01XXXXXXXXX or +8801XXXXXXXXX)";

const mapLocation = (value: unknown, path: string, errors: string[], required: boolean): Json | null => {
  if (!isObject(value)) {
    errors.push(`${path} must be an object with division, district and area`);
    return null;
  }
  for (const key of Object.keys(value)) {
    if (!LOCATION_KEYS.includes(key)) errors.push(fieldError(`${path}.${key}`));
  }
  const out: Json = {};
  const division = choice(value.division, `${path}.division`, DIVISIONS, errors, required);
  const district = text(value.district, `${path}.district`, errors, required);
  const area = text(value.area, `${path}.area`, errors, required);
  if (division) out.division = division;
  if (district) out.district = district;
  if (area) out.area = area;
  if (!required && !district && !area) errors.push(`${path} needs a district or an area`);
  return out;
};

export type CreateOrder = {
  /** Flat payload for agent_create_home_order(). */
  payload: Json;
  confirmDuplicate: boolean;
};

export const parseCreateBody = (body: unknown): CreateOrder => {
  if (!isObject(body)) throw validationError("Request body must be a JSON object.");
  const errors: string[] = [];
  const payload: Json = {};

  for (const key of Object.keys(body)) {
    if (!TOP_LEVEL.has(key)) errors.push(fieldError(key));
  }

  if (!isObject(body.customer)) {
    errors.push("customer is required: an object with name and phone");
  } else {
    for (const [key, value] of Object.entries(body.customer)) {
      const target = CUSTOMER_KEYS[key];
      if (!target) {
        errors.push(fieldError(`customer.${key}`));
        continue;
      }
      const required = key === "name" || key === "phone";
      const clean = text(value, `customer.${key}`, errors, required);
      if (clean === null) continue;
      if (key === "phone") {
        const phone = normalizePhone(clean);
        if (!phone) errors.push(`customer.phone ${PHONE_MESSAGE}`);
        else payload[target] = phone;
      } else payload[target] = clean;
    }
    for (const key of ["name", "phone"]) {
      if (!(key in body.customer)) errors.push(`customer.${key} is required`);
    }
  }

  if (body.location === undefined || body.location === null) {
    errors.push("location is required: an object with division, district and area");
  } else {
    Object.assign(payload, mapLocation(body.location, "location", errors, true) || {});
  }

  if (body.extra_locations !== undefined && body.extra_locations !== null) {
    if (!Array.isArray(body.extra_locations) || body.extra_locations.length > 5) {
      errors.push("extra_locations must be a list of at most 5 locations");
    } else if (body.extra_locations.length) {
      payload.extra_locations = body.extra_locations
        .map((entry, index) => mapLocation(entry, `extra_locations[${index}]`, errors, false))
        .filter(Boolean);
    }
  }

  const category = choice(body.category, "category", CATEGORIES, errors, true);
  if (category) payload.category = category;
  const gender = choice(body.gender, "gender", GENDERS, errors, true);
  if (gender) payload.gender = gender;
  const rooms = wholeNumber(body.rooms, "rooms", 1, 50, errors, true);
  if (rooms !== null) payload.rooms = rooms;
  const bathrooms = wholeNumber(body.bathrooms, "bathrooms", 1, 50, errors);
  if (bathrooms !== null) payload.bath_room = bathrooms >= 5 ? "5+" : String(bathrooms);
  const budget = wholeNumber(body.max_budget, "max_budget", 1, 10_000_000, errors, true);
  if (budget !== null) payload.max_budget = budget;

  const moveIn = text(body.move_in_date, "move_in_date", errors, true);
  if (moveIn !== null) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(moveIn) || Number.isNaN(Date.parse(`${moveIn}T00:00:00Z`))) {
      errors.push("move_in_date must be a date like 2026-12-31");
    } else payload.move_in_date = moveIn;
  }

  if (body.preferences !== undefined && body.preferences !== null) {
    if (!isObject(body.preferences)) errors.push("preferences must be an object");
    else {
      for (const [key, value] of Object.entries(body.preferences)) {
        const spec = PREFERENCES[key];
        if (!spec) {
          errors.push(fieldError(`preferences.${key}`));
          continue;
        }
        const match = choice(value, `preferences.${key}`, spec.values, errors);
        if (match) payload[spec.payload] = match;
      }
    }
  }

  const notes = text(body.notes, "notes", errors);
  if (notes !== null) {
    if (notes.length > 1000) errors.push("notes is too long (1000 characters at most)");
    else payload.notes = notes;
  }

  if (body.confirm_duplicate !== undefined && typeof body.confirm_duplicate !== "boolean") {
    errors.push("confirm_duplicate must be true or false");
  }

  if (errors.length) throw validationError("Request body is not valid.", errors);
  return { payload, confirmDuplicate: body.confirm_duplicate === true };
};

export const parsePhoneQuery = (params: URLSearchParams): string => {
  for (const key of params.keys()) {
    if (key !== "phone") throw validationError(`${key} is not a known parameter. Use ?phone=01XXXXXXXXX.`);
  }
  const raw = (params.get("phone") || "").trim();
  if (!raw) throw validationError("phone is required, e.g. ?phone=01712345678");
  const phone = normalizePhone(raw);
  if (!phone) throw validationError(`phone ${PHONE_MESSAGE}.`);
  return phone;
};

// ---------------------------------------------------------------------------
// Routes
// ---------------------------------------------------------------------------

export type RouteName = "options" | "openapi" | "create" | "byPhone" | "get" | "paymentLink";
export type Route = { name: RouteName; orderRef: string | null };

const ORDER_REF_REGEX = /^(?:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|NT-\d{4}-\d{4,})$/i;

const notFound = () => new ApiError(404, "NOT_FOUND", "Route not found");
const methodNotAllowed = (allowed: string) =>
  new ApiError(405, "METHOD_NOT_ALLOWED", `Method not allowed. Use ${allowed}.`);

/**
 * Resolves `METHOD /…/order-home/…` (also reached as `/api/v1/order-home/…`
 * through nginx). Throws ApiError 404 / 405.
 */
export const matchRoute = (method: string, pathname: string): Route => {
  const marker = `/${FUNCTION_SLUG}`;
  const at = pathname.lastIndexOf(marker);
  const rest = at === -1 ? pathname : pathname.slice(at + marker.length);
  const parts = rest.split("/").filter(Boolean);
  const verb = method.toUpperCase();

  if (parts.length === 1 && (parts[0] === "options" || parts[0] === "openapi.json")) {
    if (verb !== "GET") throw methodNotAllowed("GET");
    return { name: parts[0] === "options" ? "options" : "openapi", orderRef: null };
  }
  if (parts[0] !== "orders") throw notFound();
  if (parts.length === 1) {
    if (verb === "POST") return { name: "create", orderRef: null };
    if (verb === "GET") return { name: "byPhone", orderRef: null };
    throw methodNotAllowed("GET or POST");
  }
  if (!ORDER_REF_REGEX.test(parts[1])) throw new ApiError(404, "NOT_FOUND", "Order was not found.");
  if (parts.length === 2) {
    if (verb !== "GET") throw methodNotAllowed("GET");
    return { name: "get", orderRef: parts[1] };
  }
  if (parts.length === 3 && parts[2] === "payment-link") {
    if (verb !== "POST") throw methodNotAllowed("POST");
    return { name: "paymentLink", orderRef: parts[1] };
  }
  throw notFound();
};

// ---------------------------------------------------------------------------
// Response shaping
// ---------------------------------------------------------------------------

const parsePreferences = (raw: unknown): Row => {
  if (typeof raw !== "string" || !raw.trim()) return {};
  try {
    const parsed = JSON.parse(raw);
    return isObject(parsed) && parsed.version === "order_preferences_v1" ? parsed : { notes: raw };
  } catch {
    // Older website orders stored plain text here.
    return { notes: raw };
  }
};

const serializeLink = (link: Row | null | undefined) =>
  link
    ? {
      code: link.code,
      url: `${PAY_URL_BASE}${link.code}`,
      amount_bdt: link.amount_bdt,
      status: link.status,
      created_at: link.created_at,
      paid_at: link.paid_at ?? null,
    }
    : null;

/** `view` is the jsonb agent_home_order_view() returns. */
export const serializeOrder = (view: Row) => {
  const order: Row = view?.order || {};
  const stored = parsePreferences(order.additional_preferences);
  const additional: Row = isObject(stored.additionalRequirements) ? stored.additionalRequirements : {};
  const primary: Row = isObject(stored.primaryRequirements) ? stored.primaryRequirements : {};
  const preferences: Row = {};
  for (const [name, spec] of Object.entries(PREFERENCES)) {
    if (typeof additional[spec.stored] === "string") preferences[name] = additional[spec.stored];
  }
  return {
    id: order.id,
    order_no: view?.order_no ?? null,
    status: order.status,
    paid: view?.paid === true,
    cost_bdt: order.cost ?? null,
    source: order.source ?? "website",
    created_by: order.created_by_label ?? null,
    customer: {
      name: order.customer_name ?? null,
      phone: order.customer_phone ?? null,
      facebook_name: order.facebook_name ?? null,
      facebook_thread_url: order.facebook_thread_url ?? null,
      has_website_account: Boolean(order.user_id),
    },
    location: { division: order.division, district: order.district, area: order.area },
    extra_locations: Array.isArray(stored.extraLocations) ? stored.extraLocations : [],
    category: order.category,
    gender: primary.gender ?? null,
    rooms: order.rooms,
    bathrooms: primary.bathRoom ?? null,
    move_in_date: order.property_need_from ?? null,
    max_budget: order.max_budget ?? null,
    preferences,
    notes: typeof stored.notes === "string" ? stored.notes : null,
    payment_link: serializeLink(view?.payment_link),
    created_at: order.created_at,
    updated_at: order.updated_at,
  };
};
