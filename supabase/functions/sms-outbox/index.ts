// SMS outbox worker: sends order and payment texts through SMS Gate.
//
//   POST /sms-outbox                 send up to 5 due rows from sms_outbox, then refresh
//                                    the delivery state of rows already handed over
//   GET  /sms-outbox?action=health   check the SMS Gate login and list the linked phone(s)
//   POST /sms-outbox?action=test     body {"phone":"01XXXXXXXXX","text":"optional"}:
//                                    send one text right away (works while SMS_ENABLED is off)
//
// Called every minute by cron on the VPS (see scripts/deploy/edge-functions.sh), with
// `Authorization: Bearer <SMS_CRON_KEY>`. Rows are queued by the triggers in
// supabase/migrations/20261130090000_sms_outbox.sql. SMS Gate (https://sms-gate.app) is
// the open-source Android app capcom6/android-sms-gateway in cloud mode: this function
// calls its cloud API, which pushes the message to the owner's phone, and the phone sends
// it from its SIM. See claudedocs/SMS_GATEWAY.md for the phone setup.
//
// Environment:
//   SMS_GATE_USERNAME, SMS_GATE_PASSWORD   required; shown in the app under Cloud Server
//   SMS_CRON_KEY                           required, 32+ characters
//   SMS_GATE_BASE_URL                      optional, default https://api.sms-gate.app/3rdparty/v1
//                                          (a private server uses https://host/api/3rdparty/v1)
//   SMS_GATE_DEVICE_ID                     optional; pick one phone when several are linked
//   SMS_ENABLED                            "true" to send; otherwise rows stay pending (dry run)

import "jsr:@supabase/functions-js/edge-runtime.d.ts";

import { createAdminClient } from "../_shared/paymently.ts";
import { bearerToken, matchKey, MIN_KEY_LENGTH } from "../_shared/apiKeys.ts";
import {
  buildSmsText,
  gatewayMessageId,
  maskPhone,
  MAX_ATTEMPTS,
  nextRetryDelayMinutes,
  outboxStatusForGatewayState,
  remainingTtlSeconds,
  maxLengthFor,
  toBdE164,
} from "../_shared/sms.js";

const BATCH_SIZE = 5;
const STATE_CHECK_BATCH = 10;
const STATE_CHECK_EVERY_MS = 5 * 60_000;
const STATE_CHECK_FOR_MS = 12 * 60 * 60_000;
const GATEWAY_TIMEOUT_MS = 20_000;
const DEFAULT_BASE_URL = "https://api.sms-gate.app/3rdparty/v1";

type AdminClient = ReturnType<typeof createAdminClient>;
type OutboxRow = {
  id: number;
  phone: string;
  template: string;
  payload: Record<string, unknown>;
  attempts: number;
  created_at: string;
  gateway_message_id: string | null;
};

const env = (name: string) => Deno.env.get(name)?.trim() || "";

const json = (body: Record<string, unknown>, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json", "Cache-Control": "no-store" },
  });

class GatewayError extends Error {
  status?: number;
  constructor(message: string, status?: number) {
    super(message);
    this.name = "GatewayError";
    this.status = status;
  }
}

/** One SMS Gate API call. The password goes in the header, never in an error message. */
async function gateway(method: "GET" | "POST", path: string, body?: Record<string, unknown>) {
  const base = (env("SMS_GATE_BASE_URL") || DEFAULT_BASE_URL).replace(/\/+$/, "");
  const response = await fetch(`${base}/${path.replace(/^\/+/, "")}`, {
    method,
    headers: {
      Authorization: `Basic ${btoa(`${env("SMS_GATE_USERNAME")}:${env("SMS_GATE_PASSWORD")}`)}`,
      ...(body ? { "Content-Type": "application/json" } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(GATEWAY_TIMEOUT_MS),
  });
  const data = await response.json().catch(() => ({}));
  return { status: response.status, ok: response.ok, data };
}

const gatewayFailure = (status: number, data: Record<string, unknown>) => {
  const detail = String(data?.message || data?.error || "").slice(0, 300);
  if (status === 401 || status === 403) {
    return new GatewayError("SMS Gate rejected the username or password", status);
  }
  if (status === 503) {
    return new GatewayError(`SMS Gate queue is full or the phone is offline${detail ? `: ${detail}` : ""}`, status);
  }
  return new GatewayError(`SMS Gate ${status}${detail ? `: ${detail}` : ""}`, status);
};

/** Hands one text to SMS Gate. Returns the gateway's state for it. */
async function sendSms(messageId: string, e164: string, text: string, ttlSeconds: number) {
  const deviceId = env("SMS_GATE_DEVICE_ID");
  const { status, data } = await gateway("POST", "messages", {
    id: messageId,
    textMessage: { text },
    phoneNumbers: [e164],
    ttl: ttlSeconds,
    withDeliveryReport: true,
    ...(deviceId ? { deviceId } : {}),
  });
  // 409: SMS Gate already has this id, so an earlier attempt got through.
  if (status === 409) return "Pending";
  if (status < 200 || status >= 300) throw gatewayFailure(status, data);
  return typeof data?.state === "string" ? data.state : "Pending";
}

async function processQueue(client: AdminClient) {
  const { data: rows, error } = await client.rpc("claim_sms_outbox", { p_limit: BATCH_SIZE });
  if (error) throw error;

  const results: Array<Record<string, unknown>> = [];
  for (const row of (rows || []) as OutboxRow[]) {
    const finish = (patch: Record<string, unknown>) =>
      client.from("sms_outbox").update({ ...patch, updated_at: new Date().toISOString() }).eq("id", row.id);
    const skip = async (reason: string) => {
      await finish({ status: "skipped", last_error: reason });
      results.push({ id: row.id, status: "skipped", reason });
    };

    const text = buildSmsText(row.template, row.payload);
    const e164 = toBdE164(row.phone);
    const ttl = remainingTtlSeconds(row);
    if (!text) { await skip(`unknown template: ${row.template}`); continue; }
    if (text.length > maxLengthFor(text)) { await skip("message is too long"); continue; }
    if (!e164) { await skip("not a Bangladeshi mobile number"); continue; }
    if (ttl === null) { await skip("too old to send"); continue; }

    const messageId = gatewayMessageId(row);
    try {
      const state = await sendSms(messageId, e164, text, ttl);
      await finish({
        status: outboxStatusForGatewayState(state),
        gateway_message_id: messageId,
        gateway_state: state,
        last_error: null,
        accepted_at: new Date().toISOString(),
      });
      results.push({ id: row.id, status: "accepted", template: row.template });
    } catch (failure) {
      const message = (failure as Error)?.message?.slice(0, 500) || "unknown error";
      const delay = row.attempts < MAX_ATTEMPTS ? nextRetryDelayMinutes(row.attempts) : null;
      await finish(
        delay === null
          ? { status: "failed", last_error: message }
          : { status: "pending", last_error: message, next_attempt_at: new Date(Date.now() + delay * 60_000).toISOString() },
      );
      console.error("sms-outbox: send failed", row.id, maskPhone(row.phone), `attempt ${row.attempts}`, message);
      results.push({ id: row.id, status: delay === null ? "failed" : "retry", error: message });
    }
  }
  return results;
}

/** Asks SMS Gate what happened to texts it accepted: sent, delivered or failed. */
async function refreshStates(client: AdminClient) {
  const now = Date.now();
  const { data: rows, error } = await client
    .from("sms_outbox")
    .select("id, gateway_message_id")
    .in("status", ["accepted", "sent"])
    .not("gateway_message_id", "is", null)
    .gt("accepted_at", new Date(now - STATE_CHECK_FOR_MS).toISOString())
    .or(`checked_at.is.null,checked_at.lt.${new Date(now - STATE_CHECK_EVERY_MS).toISOString()}`)
    .order("checked_at", { ascending: true, nullsFirst: true })
    .limit(STATE_CHECK_BATCH);
  if (error) throw error;

  const results: Array<Record<string, unknown>> = [];
  for (const row of (rows || []) as Array<{ id: number; gateway_message_id: string }>) {
    const checkedAt = new Date().toISOString();
    try {
      const { status, ok, data } = await gateway("GET", `messages/${encodeURIComponent(row.gateway_message_id)}`);
      if (!ok) throw gatewayFailure(status, data);
      const state = typeof data?.state === "string" ? data.state : "";
      const next = outboxStatusForGatewayState(state);
      const recipientError = Array.isArray(data?.recipients) ? String(data.recipients[0]?.error || "") : "";
      await client.from("sms_outbox").update({
        status: next,
        gateway_state: state || null,
        checked_at: checkedAt,
        updated_at: checkedAt,
        ...(next === "failed" ? { last_error: (recipientError || `SMS Gate state: ${state}`).slice(0, 500) } : {}),
      }).eq("id", row.id);
      if (next !== "accepted") results.push({ id: row.id, status: next });
    } catch (failure) {
      // Leave the status alone; only note that a check was tried so it is not retried every minute.
      await client.from("sms_outbox").update({ checked_at: checkedAt }).eq("id", row.id);
      console.warn("sms-outbox: state check failed", row.id, (failure as Error)?.message);
    }
  }
  return results;
}

async function health() {
  const { status, ok, data } = await gateway("GET", "devices");
  if (!ok) throw gatewayFailure(status, data);
  const devices = (Array.isArray(data) ? data : []).map((device: Record<string, unknown>) => {
    const lastSeen = typeof device.lastSeen === "string" ? device.lastSeen : null;
    const minutes = lastSeen ? Math.round((Date.now() - new Date(lastSeen).getTime()) / 60_000) : null;
    return { id: device.id, name: device.name, last_seen: lastSeen, minutes_since_seen: minutes };
  });
  const wanted = env("SMS_GATE_DEVICE_ID");
  const linked = wanted ? devices.some((device) => device.id === wanted) : devices.length > 0;
  return {
    ok: linked,
    devices,
    note: linked
      ? "login works and a phone is linked (an idle phone may only check in every 15 minutes)"
      : wanted
        ? "login works but SMS_GATE_DEVICE_ID is not one of the linked phones"
        : "login works but no phone is linked: open SMS Gate on the phone and start Cloud Server",
    sms_enabled: env("SMS_ENABLED") === "true",
  };
}

async function sendTest(request: Request) {
  const body = await request.json().catch(() => ({}));
  const e164 = toBdE164(body?.phone);
  if (!e164) return json({ error: "phone must be a Bangladeshi mobile number, e.g. 01712345678" }, 400);
  const text = String(body?.text || "NewTolet: test message. SMS sending is working.").replace(/\s+/g, " ").trim();
  if (text.length > maxLengthFor(text)) return json({ error: `text must be ${maxLengthFor(text)} characters or fewer` }, 400);
  const messageId = `nt-test-${Date.now().toString(36)}`;
  const state = await sendSms(messageId, e164, text, 600);
  return json({ ok: true, message_id: messageId, state, note: "handed to SMS Gate; the phone sends it within about a minute" });
}

Deno.serve(async (request) => {
  const cronKey = env("SMS_CRON_KEY");
  if (cronKey.length < MIN_KEY_LENGTH || !env("SMS_GATE_USERNAME") || !env("SMS_GATE_PASSWORD")) {
    console.error("sms-outbox: SMS_GATE_USERNAME, SMS_GATE_PASSWORD or SMS_CRON_KEY is not configured");
    return json({ error: "SMS sending is not configured" }, 503);
  }
  const candidate = bearerToken(request.headers.get("authorization"));
  if (!(await matchKey(candidate, [{ label: "cron", key: cronKey }]))) {
    return json({ error: "Unauthorized" }, 401);
  }

  try {
    const action = new URL(request.url).searchParams.get("action");
    if (request.method === "GET" && action === "health") {
      const result = await health();
      return json(result, result.ok ? 200 : 502);
    }
    if (request.method !== "POST") return json({ error: "Method not allowed" }, 405);
    if (action === "test") return await sendTest(request);

    const client = createAdminClient();
    if (env("SMS_ENABLED") !== "true") {
      return json({ processed: [], note: "SMS_ENABLED is not true; queue left untouched" });
    }
    const processed = await processQueue(client);
    const updated = await refreshStates(client);
    return json({ processed, updated });
  } catch (error) {
    const status = error instanceof GatewayError && error.status ? 502 : 500;
    console.error("sms-outbox: run failed", (error as Error)?.message);
    return json({ error: (error as Error)?.message?.slice(0, 300) || "failed" }, status);
  }
});
