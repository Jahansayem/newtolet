// OpenAPI 3 description of the Order Stats API, served at GET /openapi.json.
// No Deno imports: tests load this file in Node.

import { COUNT_KEYS, DEFAULT_RECENT, DEFAULT_TZ, MAX_RECENT, ORDER_FIELDS, SERIES, type SeriesName } from "./validation.ts";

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
  description: "IANA time zone that decides where an hour, a day, a week and a month begin.",
  schema: { type: "string", default: DEFAULT_TZ },
};

const untilParam = {
  name: "until",
  in: "query",
  required: false,
  description: "The last period is the one holding this date. Default: now.",
  schema: { type: "string", format: "date" },
};

const counts = Object.fromEntries(COUNT_KEYS.map((key) => [key, { type: "integer" }]));

const seriesPath = (name: SeriesName, summary: string) => {
  const spec = SERIES[name];
  return {
    get: {
      operationId: `get${name[0].toUpperCase()}${name.slice(1)}`,
      summary,
      parameters: [
        {
          name: spec.param,
          in: "query",
          required: false,
          description: `How many ${spec.param} to return, ending with the current one.`,
          schema: { type: "integer", minimum: 1, maximum: spec.max, default: spec.fallback },
        },
        untilParam,
        tzParam,
      ],
      responses: { "200": ok("The periods, oldest first", { type: "array", items: { $ref: "#/components/schemas/Period" } }), ...errors },
    },
  };
};

export const openApiSpec = () => ({
  openapi: "3.0.3",
  info: {
    title: "NewTolet Order Stats API",
    version: "1.0.0",
    description:
      "Read-only reports on Order Home orders: how many were placed, how many are paid and unpaid, and how much was paid, " +
      "per hour, day, week and month. Nothing can be created, changed or deleted through this API.",
  },
  servers: [{ url: "https://www.newtolet.com/api/v1/order-stats" }],
  security: [{ bearerAuth: [] }],
  paths: {
    "/summary": {
      get: {
        operationId: "getSummary",
        summary: "All-time totals, plus the current and the previous hour, day, week and month",
        parameters: [tzParam],
        responses: { "200": ok("The summary", { $ref: "#/components/schemas/Summary" }), ...errors },
      },
    },
    "/hourly": seriesPath("hourly", "One row per hour, empty hours included"),
    "/daily": seriesPath("daily", "One row per day, empty days included"),
    "/weekly": seriesPath("weekly", "One row per week (Monday to Sunday), empty weeks included"),
    "/monthly": seriesPath("monthly", "One row per calendar month, empty months included"),
    "/recent": {
      get: {
        operationId: "getRecent",
        summary: "The newest orders, without the customer's name or contact",
        parameters: [
          { name: "limit", in: "query", required: false, schema: { type: "integer", minimum: 1, maximum: MAX_RECENT, default: DEFAULT_RECENT } },
        ],
        responses: { "200": ok("The orders, newest first", { type: "array", items: { $ref: "#/components/schemas/Order" } }), ...errors },
      },
    },
  },
  components: {
    securitySchemes: { bearerAuth: { type: "http", scheme: "bearer" } },
    schemas: {
      Counts: {
        type: "object",
        description:
          "orders to verified_amount_bdt describe orders PLACED in the period: paid (past pending_payment, or with a payment record), " +
          "paid_verified (the part of paid with a payment record), unpaid (not paid, not cancelled), cancelled, refunded, " +
          "from_messenger (placed by a Muse agent). payments and payments_amount_bdt describe orders that BECAME PAID in the period.",
        properties: counts,
      },
      Period: {
        type: "object",
        properties: {
          period: { type: "string", description: "Hour 2026-12-07T14:00, day 2026-12-07, week 2026-12-07 (its Monday), month 2026-12." },
          period_start_utc: { type: "string", format: "date-time" },
          ...counts,
        },
      },
      Summary: {
        type: "object",
        properties: {
          generated_at: { type: "string", format: "date-time" },
          timezone: { type: "string" },
          totals: { $ref: "#/components/schemas/Counts" },
          ...Object.fromEntries(
            ["this_hour", "last_hour", "today", "yesterday", "this_week", "last_week", "this_month", "last_month"]
              .map((key) => [key, { $ref: "#/components/schemas/Period" }]),
          ),
        },
      },
      Order: { type: "object", properties: Object.fromEntries(ORDER_FIELDS.map((field) => [field, {}])) },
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
