// Order Home API for the Muse AI agents (Messenger).
//
// Public base URL: https://www.newtolet.com/api/v1/order-home  (nginx proxies it to this function)
// Direct URL:      https://api.newtolet.com/functions/v1/order-home
//
//   GET    /options                      allowed values and the service fee
//   GET    /openapi.json                 OpenAPI 3 description of this API
//   POST   /orders                       place an order (Idempotency-Key header supported)
//   GET    /orders?phone=01XXXXXXXXX     a customer's orders
//   GET    /orders/{id}                  one order, whether it is paid, its payment link
//   POST   /orders/{id}/payment-link     create / return the order's payment link
//
// {id} is the order's uuid or its order number (NT-2026-0001).
//
// Auth: `Authorization: Bearer <key>`. ORDER_HOME_API_KEYS holds a
// `label:key,label:key` list; the label is recorded on every order.
//
// This file only authenticates, routes and shapes JSON. The price, the checks
// and every write live in the agent_* SQL functions
// (supabase/migrations/20261201090000_order_home_agent_api.sql). The
// service-role client bypasses RLS, so nothing here writes to a table directly.

import "jsr:@supabase/functions-js/edge-runtime.d.ts";

import { ApiError, errorBody, fromDbError, okBody, validationError } from "../_shared/apiErrors.ts";
import { ApiKeyConfigError, bearerToken, matchKey, parseKeyList } from "../_shared/apiKeys.ts";
import { createAdminClient } from "../_shared/paymently.ts";
import { openApiSpec } from "./openapi.ts";
import {
  matchRoute,
  MAX_BODY_BYTES,
  options,
  parseCreateBody,
  parsePhoneQuery,
  type Route,
  serializeOrder,
} from "./validation.ts";

const RATE_LIMIT_PER_MINUTE = 120;

const baseHeaders = {
  "Access-Control-Allow-Headers": "Authorization, Content-Type, Idempotency-Key",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Max-Age": "86400",
  "Cache-Control": "private, no-store",
  "Content-Type": "application/json",
};

// deno-lint-ignore no-explicit-any
type Row = Record<string, any>;
type AdminClient = ReturnType<typeof createAdminClient>;
type Context = { supabase: AdminClient; label: string; request: Request; url: URL };

const json = (body: unknown, status = 200, extraHeaders: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { ...baseHeaders, ...extraHeaders } });

const getKeys = () => {
  const keys = parseKeyList(Deno.env.get("ORDER_HOME_API_KEYS"), "ORDER_HOME_API_KEYS");
  if (!keys.length) throw new ApiKeyConfigError("ORDER_HOME_API_KEYS is not set");
  return keys;
};

const rpc = async (supabase: AdminClient, fn: string, args: Row) => {
  const { data, error } = await supabase.rpc(fn, args);
  if (error) {
    const mapped = fromDbError(error);
    if (mapped.status >= 500) console.error(`order-home rpc ${fn} failed:`, error.message, error.code || "");
    throw mapped;
  }
  return data;
};

const readBody = async (request: Request): Promise<unknown> => {
  const declared = Number(request.headers.get("content-length") || 0);
  if (declared > MAX_BODY_BYTES) throw validationError("Request body is too large.");
  const raw = await request.text();
  if (raw.length > MAX_BODY_BYTES) throw validationError("Request body is too large.");
  if (!raw.trim()) return {};
  try {
    return JSON.parse(raw);
  } catch {
    throw validationError("Request body must be valid JSON.");
  }
};

// ---------------------------------------------------------------------------
// Handlers
// ---------------------------------------------------------------------------

const getOptions = async ({ supabase }: Context) => {
  const pricing = await rpc(supabase, "order_home_pricing", {}) as Row;
  return json(okBody({ ...options(), service_fee_bdt: pricing?.payable_bdt ?? null }));
};

const createOrder = async ({ supabase, label, request }: Context) => {
  const { payload, confirmDuplicate } = parseCreateBody(await readBody(request));
  const view = await rpc(supabase, "agent_create_home_order", {
    p_actor_label: label,
    p_payload: payload,
    p_idempotency_key: (request.headers.get("idempotency-key") || "").trim() || null,
    p_confirm_duplicate: confirmDuplicate,
  }) as Row;
  // A retried Idempotency-Key returns the original order with 200 instead of 201.
  return json(okBody(serializeOrder(view)), view.created ? 201 : 200);
};

const ordersByPhone = async ({ supabase, url }: Context) => {
  const phone = parsePhoneQuery(url.searchParams);
  const views = await rpc(supabase, "agent_home_orders_by_phone", { p_phone: phone }) as Row[];
  return json(okBody((views || []).map(serializeOrder)));
};

const resolveOrder = async (supabase: AdminClient, orderRef: string) =>
  await rpc(supabase, "agent_home_order_resolve", { p_ref: orderRef }) as string;

const getOrder = async ({ supabase }: Context, orderRef: string) => {
  const orderId = await resolveOrder(supabase, orderRef);
  const view = await rpc(supabase, "agent_home_order_view", { p_order_id: orderId }) as Row | null;
  if (!view) throw new ApiError(404, "NOT_FOUND", "Order was not found.");
  return json(okBody(serializeOrder(view)));
};

const createPaymentLink = async ({ supabase, label }: Context, orderRef: string) => {
  const orderId = await resolveOrder(supabase, orderRef);
  const view = await rpc(supabase, "agent_home_order_payment_link", { p_actor_label: label, p_order_id: orderId }) as Row;
  return json(
    okBody({ ...serializeOrder(view), sms_queued: view.sms_queued === true }),
    view.link_created ? 201 : 200,
  );
};

const dispatch = (route: Route, ctx: Context) => {
  const orderRef = route.orderRef as string;
  switch (route.name) {
    case "options": return getOptions(ctx);
    case "openapi": return Promise.resolve(json(openApiSpec()));
    case "create": return createOrder(ctx);
    case "byPhone": return ordersByPhone(ctx);
    case "get": return getOrder(ctx, orderRef);
    case "paymentLink": return createPaymentLink(ctx, orderRef);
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
    // Its own counter, apart from the same label on the Customer Orders API.
    const allowed = await rpc(supabase, "co_rate_limit_hit", { p_key_label: `order-home:${key.label}`, p_limit: RATE_LIMIT_PER_MINUTE });
    if (allowed === false) {
      return json(
        errorBody(new ApiError(429, "RATE_LIMITED", `Too many requests (limit ${RATE_LIMIT_PER_MINUTE} per minute). Try again shortly.`)),
        429,
        { "Retry-After": String(60 - new Date().getUTCSeconds()) },
      );
    }

    // Audit trail for writes: which key did what. The label is logged, never the key.
    if (request.method !== "GET") console.log(`order-home ${key.label} ${request.method} ${url.pathname}`);

    return await dispatch(route, { supabase, label: key.label, request, url });
  } catch (error) {
    if (error instanceof ApiError) return json(errorBody(error), error.status);
    if (error instanceof ApiKeyConfigError) {
      console.error("Order Home API configuration error:", error.message);
      return json(errorBody(new ApiError(500, "INTERNAL_ERROR", "Order Home API is not configured")), 500);
    }
    console.error("Order Home API error:", error);
    return json(errorBody(new ApiError(500, "INTERNAL_ERROR", "Unexpected error")), 500);
  }
});
