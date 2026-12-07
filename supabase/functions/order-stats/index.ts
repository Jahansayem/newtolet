// Order Stats API: read-only Order Home reports for the owner's dashboard (LifeOS).
//
// Public base URL: https://www.newtolet.com/api/v1/order-stats  (nginx proxies it to this function)
// Direct URL:      https://api.newtolet.com/functions/v1/order-stats
//
//   GET /summary               all-time totals, plus the current and previous hour, day, week, month
//   GET /hourly?hours=48       one row per hour
//   GET /daily?days=30         one row per day
//   GET /weekly?weeks=12       one row per week (Monday to Sunday)
//   GET /monthly?months=12     one row per calendar month
//   GET /recent?limit=20       the newest orders, without the customer's name or contact
//   GET /openapi.json          OpenAPI 3 description of this API
//
// Auth: `Authorization: Bearer <key>`, the same keys as the Listing Stats API
// (LISTING_STATS_API_KEYS, a `label:key,label:key` list).
//
// GET is the only method. This file only authenticates, routes and shapes JSON;
// every number comes from the agent_order_* SQL functions
// (supabase/migrations/20261208090000_order_stats_api.sql), which only read.

import "jsr:@supabase/functions-js/edge-runtime.d.ts";

import { ApiError, errorBody, fromDbError, okBody } from "../_shared/apiErrors.ts";
import { ApiKeyConfigError, bearerToken, matchKey, parseKeyList } from "../_shared/apiKeys.ts";
import { createAdminClient } from "../_shared/paymently.ts";
import { openApiSpec } from "./openapi.ts";
import {
  matchRoute,
  parseRecentQuery,
  parseSeriesQuery,
  parseSummaryQuery,
  type Route,
  serializeOrder,
  type SeriesName,
} from "./validation.ts";

const RATE_LIMIT_PER_MINUTE = 120;

const baseHeaders = {
  "Access-Control-Allow-Headers": "Authorization, Content-Type",
  "Access-Control-Allow-Methods": "GET, OPTIONS",
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Max-Age": "86400",
  "Cache-Control": "private, no-store",
  "Content-Type": "application/json",
};

// deno-lint-ignore no-explicit-any
type Row = Record<string, any>;
type AdminClient = ReturnType<typeof createAdminClient>;
type Context = { supabase: AdminClient; params: URLSearchParams };

const json = (body: unknown, status = 200, extraHeaders: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { ...baseHeaders, ...extraHeaders } });

const getKeys = () => {
  const keys = parseKeyList(Deno.env.get("LISTING_STATS_API_KEYS"), "LISTING_STATS_API_KEYS");
  if (!keys.length) throw new ApiKeyConfigError("LISTING_STATS_API_KEYS is not set");
  return keys;
};

const rpc = async (supabase: AdminClient, fn: string, args: Row) => {
  const { data, error } = await supabase.rpc(fn, args);
  if (error) {
    const mapped = fromDbError(error);
    if (mapped.status >= 500) console.error(`order-stats rpc ${fn} failed:`, error.message, error.code || "");
    throw mapped;
  }
  return data;
};

// ---------------------------------------------------------------------------
// Handlers
// ---------------------------------------------------------------------------

const getSummary = async ({ supabase, params }: Context) => {
  const { tz } = parseSummaryQuery(params);
  return json(okBody(await rpc(supabase, "agent_order_stats_summary", { p_tz: tz })));
};

const getSeries = async (name: SeriesName, { supabase, params }: Context) => {
  const { unit, count, until, tz } = parseSeriesQuery(name, params);
  const rows = await rpc(supabase, "agent_order_stats_series", { p_unit: unit, p_count: count, p_until: until, p_tz: tz }) as Row[];
  return json(okBody(rows || [], { unit, timezone: tz, until, count: (rows || []).length }));
};

const getRecent = async ({ supabase, params }: Context) => {
  const { limit } = parseRecentQuery(params);
  const rows = await rpc(supabase, "agent_order_recent", { p_limit: limit }) as Row[];
  return json(okBody((rows || []).map(serializeOrder), { limit, count: (rows || []).length }));
};

const dispatch = (route: Route, ctx: Context) => {
  switch (route.name) {
    case "summary": return getSummary(ctx);
    case "recent": return getRecent(ctx);
    case "openapi": return Promise.resolve(json(openApiSpec()));
    default: return getSeries(route.name, ctx);
  }
};

Deno.serve(async (request) => {
  if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: baseHeaders });

  try {
    // Authenticate before anything else, so an unauthenticated caller learns nothing about routes.
    const key = await matchKey(bearerToken(request.headers.get("authorization")), getKeys());
    if (!key) {
      return json(
        errorBody(new ApiError(401, "UNAUTHORIZED", "A valid API key is required: Authorization: Bearer <key>.")),
        401,
        { "WWW-Authenticate": "Bearer" },
      );
    }

    const url = new URL(request.url);
    const route = matchRoute(request.method, url.pathname);

    const supabase = createAdminClient();
    // Its own counter, apart from the same key on the Listing Stats API.
    const allowed = await rpc(supabase, "co_rate_limit_hit", { p_key_label: `order-stats:${key.label}`, p_limit: RATE_LIMIT_PER_MINUTE });
    if (allowed === false) {
      return json(
        errorBody(new ApiError(429, "RATE_LIMITED", `Too many requests (limit ${RATE_LIMIT_PER_MINUTE} per minute). Try again shortly.`)),
        429,
        { "Retry-After": String(60 - new Date().getUTCSeconds()) },
      );
    }

    return await dispatch(route, { supabase, params: url.searchParams });
  } catch (error) {
    if (error instanceof ApiError) return json(errorBody(error), error.status);
    if (error instanceof ApiKeyConfigError) {
      console.error("Order Stats API configuration error:", error.message);
      return json(errorBody(new ApiError(500, "INTERNAL_ERROR", "Order Stats API is not configured")), 500);
    }
    console.error("Order Stats API error:", error);
    return json(errorBody(new ApiError(500, "INTERNAL_ERROR", "Unexpected error")), 500);
  }
});
