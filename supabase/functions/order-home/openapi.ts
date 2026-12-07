// OpenAPI 3 description of the Order Home API, served at GET /openapi.json so a
// Muse connector can be built from it. No Deno imports: tests load this file in Node.

import { CATEGORIES, DIVISIONS, GENDERS, ORDER_STATUSES, PREFERENCES } from "./validation.ts";

const location = (required: boolean) => ({
  type: "object",
  additionalProperties: false,
  ...(required ? { required: ["division", "district", "area"] } : {}),
  properties: {
    division: { type: "string", enum: DIVISIONS },
    district: { type: "string", maxLength: 100, example: "Dhaka" },
    area: { type: "string", maxLength: 255, example: "Mirpur" },
  },
});

const errorResponse = (description: string) => ({
  description,
  content: { "application/json": { schema: { $ref: "#/components/schemas/Error" } } },
});

const orderResponse = (description: string) => ({
  description,
  content: { "application/json": { schema: { $ref: "#/components/schemas/OrderResponse" } } },
});

const orderIdParam = {
  name: "id",
  in: "path",
  required: true,
  description: "The order's id (uuid) or its order number (NT-2026-0001).",
  schema: { type: "string" },
};

export const openApiSpec = () => ({
  openapi: "3.0.3",
  info: {
    title: "NewTolet Order Home API",
    version: "1.0.0",
    description:
      "Place a customer's house-search order (the same order the newtolet.com Order Home form creates) and, " +
      "when the customer agrees to pay, create a payment link under it. An order is unpaid until its link is paid.",
  },
  servers: [{ url: "https://www.newtolet.com/api/v1/order-home" }],
  security: [{ bearerAuth: [] }],
  paths: {
    "/options": {
      get: {
        operationId: "getOptions",
        summary: "Allowed values for an order, and the service fee",
        responses: { "200": { description: "The option lists" }, "401": errorResponse("Missing or unknown key") },
      },
    },
    "/orders": {
      post: {
        operationId: "createOrder",
        summary: "Place an order once every required detail is collected",
        parameters: [{
          name: "Idempotency-Key",
          in: "header",
          required: false,
          description: "A value unique to this order attempt. Sending it again returns the first order instead of a second one.",
          schema: { type: "string", maxLength: 200 },
        }],
        requestBody: {
          required: true,
          content: { "application/json": { schema: { $ref: "#/components/schemas/NewOrder" } } },
        },
        responses: {
          "201": orderResponse("Order placed"),
          "200": orderResponse("The order this Idempotency-Key already created"),
          "400": errorResponse("A field is missing or not valid"),
          "401": errorResponse("Missing or unknown key"),
          "409": errorResponse("The customer already has an open order for this area (existing_order_id)"),
          "429": errorResponse("Too many requests"),
        },
      },
      get: {
        operationId: "listOrdersByPhone",
        summary: "A customer's orders, newest first",
        parameters: [{
          name: "phone",
          in: "query",
          required: true,
          schema: { type: "string", example: "01712345678" },
        }],
        responses: {
          "200": { description: "Up to 20 orders" },
          "400": errorResponse("phone is missing or not valid"),
          "401": errorResponse("Missing or unknown key"),
        },
      },
    },
    "/orders/{id}": {
      get: {
        operationId: "getOrder",
        summary: "One order, with whether it is paid and its payment link",
        parameters: [orderIdParam],
        responses: {
          "200": orderResponse("The order"),
          "401": errorResponse("Missing or unknown key"),
          "404": errorResponse("Order not found"),
        },
      },
    },
    "/orders/{id}/payment-link": {
      post: {
        operationId: "createPaymentLink",
        summary: "Create the order's payment link, or return the one that is still active",
        description:
          "Takes no body. The amount is the order's service fee. The customer is also texted the link. " +
          "Send payment_link.url to the customer; the order becomes paid when they pay.",
        parameters: [orderIdParam],
        responses: {
          "201": orderResponse("A new link was created"),
          "200": orderResponse("The link that was already active"),
          "401": errorResponse("Missing or unknown key"),
          "404": errorResponse("Order not found"),
          "409": errorResponse("The order is already paid or is cancelled"),
        },
      },
    },
  },
  components: {
    securitySchemes: { bearerAuth: { type: "http", scheme: "bearer" } },
    schemas: {
      NewOrder: {
        type: "object",
        additionalProperties: false,
        required: ["customer", "location", "category", "gender", "rooms", "move_in_date", "max_budget"],
        properties: {
          customer: {
            type: "object",
            additionalProperties: false,
            required: ["name", "phone"],
            properties: {
              name: { type: "string", maxLength: 80 },
              phone: { type: "string", description: "Bangladeshi mobile: 01XXXXXXXXX or +8801XXXXXXXXX" },
              facebook_name: { type: "string", maxLength: 120 },
              facebook_thread_url: { type: "string", maxLength: 500 },
            },
          },
          location: location(true),
          extra_locations: { type: "array", maxItems: 5, items: location(false) },
          category: { type: "string", enum: CATEGORIES },
          gender: { type: "string", enum: GENDERS, description: "Who the home is for" },
          rooms: { type: "integer", minimum: 1, maximum: 50 },
          bathrooms: { type: "integer", minimum: 1, maximum: 50 },
          move_in_date: { type: "string", format: "date", description: "Today or later (Dhaka time)" },
          max_budget: { type: "integer", minimum: 1, description: "Highest monthly rent in BDT" },
          preferences: {
            type: "object",
            additionalProperties: false,
            properties: Object.fromEntries(
              Object.entries(PREFERENCES).map(([name, spec]) => [name, { type: "string", enum: spec.values }]),
            ),
          },
          notes: { type: "string", maxLength: 1000 },
          confirm_duplicate: {
            type: "boolean",
            description: "Send true only after a 409, when the customer really wants a second order for the same area.",
          },
        },
      },
      PaymentLink: {
        type: "object",
        nullable: true,
        properties: {
          code: { type: "string" },
          url: { type: "string", description: "Send this to the customer" },
          amount_bdt: { type: "integer" },
          status: { type: "string", enum: ["ACTIVE", "PAID", "CANCELLED"] },
          created_at: { type: "string", format: "date-time" },
          paid_at: { type: "string", format: "date-time", nullable: true },
        },
      },
      Order: {
        type: "object",
        properties: {
          id: { type: "string", format: "uuid" },
          order_no: { type: "string", nullable: true, example: "NT-2026-0001" },
          status: { type: "string", enum: ORDER_STATUSES },
          paid: { type: "boolean" },
          cost_bdt: { type: "integer", description: "The service fee, if the customer chooses to pay" },
          payment_link: { $ref: "#/components/schemas/PaymentLink" },
        },
      },
      OrderResponse: {
        type: "object",
        properties: { success: { type: "boolean" }, data: { $ref: "#/components/schemas/Order" } },
      },
      Error: {
        type: "object",
        properties: {
          success: { type: "boolean", example: false },
          error: {
            type: "object",
            properties: {
              code: { type: "string" },
              message: { type: "string" },
              details: { type: "array", items: { type: "string" } },
              existing_order_id: { type: "string" },
            },
          },
        },
      },
    },
  },
});
