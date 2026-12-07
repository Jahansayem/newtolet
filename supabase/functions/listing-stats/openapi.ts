// OpenAPI 3 description of the Listing Stats API, served at GET /openapi.json.
// No Deno imports: tests load this file in Node.

import {
  COUNT_KEYS,
  DEFAULT_DAYS,
  DEFAULT_HOURS,
  DEFAULT_RECENT,
  DEFAULT_TZ,
  LISTING_FIELDS,
  MAX_DAYS,
  MAX_HOURS,
  MAX_RECENT,
} from "./validation.ts";

const errorResponse = (description: string) => ({
  description,
  content: { "application/json": { schema: { $ref: "#/components/schemas/Error" } } },
});

const errors = {
  "400": errorResponse("A query parameter is not valid"),
  "401": errorResponse("Missing or unknown key"),
  "429": errorResponse("Too many requests"),
};

const ok = (description: string, schema: Record<string, unknown>) => ({
  description,
  content: {
    "application/json": {
      schema: { type: "object", properties: { success: { type: "boolean", enum: [true] }, data: schema, meta: { type: "object" } } },
    },
  },
});

const tzParam = {
  name: "tz",
  in: "query",
  required: false,
  description: "IANA time zone that decides where a day and an hour begin.",
  schema: { type: "string", default: DEFAULT_TZ },
};

const counts = Object.fromEntries(COUNT_KEYS.map((key) => [key, { type: "integer" }]));

export const openApiSpec = () => ({
  openapi: "3.0.3",
  info: {
    title: "NewTolet Listing Stats API",
    version: "1.0.0",
    description:
      "Read-only numbers about NewTolet listings: totals now, counts per day and per hour, and the newest listings. " +
      "Nothing can be created, changed or deleted through this API.",
  },
  servers: [{ url: "https://www.newtolet.com/api/v1/listing-stats" }],
  security: [{ bearerAuth: [] }],
  paths: {
    "/summary": {
      get: {
        operationId: "getSummary",
        summary: "Totals now, plus today and the current hour",
        parameters: [tzParam],
        responses: { "200": ok("The summary", { $ref: "#/components/schemas/Summary" }), ...errors },
      },
    },
    "/daily": {
      get: {
        operationId: "getDaily",
        summary: "One row per calendar day, days without activity included",
        parameters: [
          { name: "days", in: "query", required: false, description: "Number of days ending today (or ending `to`). Not together with `from`.", schema: { type: "integer", minimum: 1, maximum: MAX_DAYS, default: DEFAULT_DAYS } },
          { name: "from", in: "query", required: false, description: "First day, included.", schema: { type: "string", format: "date" } },
          { name: "to", in: "query", required: false, description: "Last day, included. Default: today.", schema: { type: "string", format: "date" } },
          tzParam,
        ],
        responses: { "200": ok("The days, oldest first", { type: "array", items: { $ref: "#/components/schemas/Day" } }), ...errors },
      },
    },
    "/hourly": {
      get: {
        operationId: "getHourly",
        summary: "One row per hour, hours without activity included",
        parameters: [
          { name: "hours", in: "query", required: false, description: "Number of hours ending now (or ending `to`). Not together with `from`.", schema: { type: "integer", minimum: 1, maximum: MAX_HOURS, default: DEFAULT_HOURS } },
          { name: "from", in: "query", required: false, description: "A time inside the first hour, with a zone (2026-12-31T18:00:00Z).", schema: { type: "string", format: "date-time" } },
          { name: "to", in: "query", required: false, description: "A time inside the last hour, with a zone. Default: now.", schema: { type: "string", format: "date-time" } },
          tzParam,
        ],
        responses: { "200": ok("The hours, oldest first", { type: "array", items: { $ref: "#/components/schemas/Hour" } }), ...errors },
      },
    },
    "/recent": {
      get: {
        operationId: "getRecent",
        summary: "The newest listings, public fields only",
        parameters: [
          { name: "since", in: "query", required: false, description: "Only listings created after this time (with a zone).", schema: { type: "string", format: "date-time" } },
          { name: "limit", in: "query", required: false, schema: { type: "integer", minimum: 1, maximum: MAX_RECENT, default: DEFAULT_RECENT } },
        ],
        responses: { "200": ok("The listings, newest first", { type: "array", items: { $ref: "#/components/schemas/Listing" } }), ...errors },
      },
    },
  },
  components: {
    securitySchemes: { bearerAuth: { type: "http", scheme: "bearer" } },
    schemas: {
      Counts: {
        type: "object",
        description:
          "created: listings posted. pending_now: posted then and still waiting for review. approved / rejected: by the time of the latest review. " +
          "updated: last edited then. deactivated: switched off by the owner. deleted: removed by staff. expired: the 60-day freshness date passed.",
        properties: counts,
      },
      Day: { type: "object", properties: { date: { type: "string", format: "date" }, ...counts } },
      Hour: {
        type: "object",
        properties: {
          hour: { type: "string", description: "Start of the hour in the requested time zone, e.g. 2026-12-07T14:00" },
          hour_utc: { type: "string", format: "date-time" },
          ...counts,
        },
      },
      Summary: {
        type: "object",
        properties: {
          generated_at: { type: "string", format: "date-time" },
          timezone: { type: "string" },
          today_date: { type: "string", format: "date" },
          totals: {
            type: "object",
            description: "Listings as they stand now. public = approved, active and not deleted; expired, rented, featured and pinned are parts of public.",
            properties: Object.fromEntries(
              ["live", "approved", "pending", "rejected", "public", "inactive", "expired", "rented", "featured", "pinned", "deleted"]
                .map((key) => [key, { type: "integer" }]),
            ),
          },
          created: {
            type: "object",
            properties: Object.fromEntries(
              ["this_hour", "today", "yesterday", "last_24h", "last_7d", "last_30d"].map((key) => [key, { type: "integer" }]),
            ),
          },
          today: { $ref: "#/components/schemas/Counts" },
          this_hour: { $ref: "#/components/schemas/Counts" },
          created_today_by_category: { type: "array", items: { $ref: "#/components/schemas/NameCount" } },
          created_today_by_district: { type: "array", items: { $ref: "#/components/schemas/NameCount" } },
        },
      },
      NameCount: { type: "object", properties: { name: { type: "string" }, count: { type: "integer" } } },
      Listing: {
        type: "object",
        properties: {
          ...Object.fromEntries(LISTING_FIELDS.map((field) => [field, {}])),
          url: { type: "string", nullable: true, description: "The listing's page; null unless the listing is public." },
        },
      },
      Error: {
        type: "object",
        properties: {
          success: { type: "boolean", enum: [false] },
          error: {
            type: "object",
            properties: { code: { type: "string" }, message: { type: "string" }, details: { type: "array", items: { type: "string" } } },
          },
        },
      },
    },
  },
});
