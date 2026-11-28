import { Request, Response } from "express";
import { randomUUID } from "crypto";
import { prisma } from "../config/prisma";
import { computeCartPricing, getPricingMaps } from "../services/offer.service";
import {
  checkEsewaTransactionStatus,
  createEsewaForm,
  formatEsewaAmount,
  verifyEsewaCallback,
} from "../services/esewa.service";
import { orderToClient } from "./products.controller";

type IntentItem = {
  productId: number;
  quantity: number;
  unitPrice: number;
  subtotal: number;
};

const ORDER_INCLUDE = {
  user: { select: { id: true, name: true, email: true } },
  items: {
    include: { product: { select: { id: true, name: true, image: true } } },
  },
} as const;

const stripTrailingSlash = (value: string) => value.replace(/\/+$/, "");

const resolveRedirectUrls = (req: Request) => {
  const allowedOrigins = [
    process.env.FRONTEND_URL,
    "http://localhost:5173",
    "http://localhost:5174",
  ]
    .filter(Boolean)
    .map((origin) => stripTrailingSlash(origin as string));

  const requestOrigin = req.headers.origin
    ? stripTrailingSlash(req.headers.origin)
    : "";
  const fallbackOrigin = stripTrailingSlash(
    process.env.FRONTEND_URL || "http://localhost:5173"
  );
  const baseOrigin =
    requestOrigin && allowedOrigins.includes(requestOrigin)
      ? requestOrigin
      : fallbackOrigin;

  return {
    successUrl:
      process.env.ESEWA_SUCCESS_URL || `${baseOrigin}/payment/success`,
    failureUrl:
      process.env.ESEWA_FAILURE_URL || `${baseOrigin}/payment/failure`,
  };
};

const normalizeItems = (
  items: { productId: string | number; quantity: string | number }[]
): { productId: number; quantity: number }[] | null => {
  if (!Array.isArray(items) || items.length === 0) return null;

  const merged = new Map<number, number>();
  for (const item of items) {
    const productId = Number(item.productId);
    const quantity = Number(item.quantity);
    if (!Number.isInteger(productId) || productId <= 0) return null;
    if (!Number.isInteger(quantity) || quantity <= 0) return null;
    merged.set(productId, (merged.get(productId) ?? 0) + quantity);
  }

  return [...merged.entries()].map(([productId, quantity]) => ({
    productId,
    quantity,
  }));
};

const parseIntentItems = (value: unknown): IntentItem[] => {
  if (!Array.isArray(value)) throw new Error("Invalid payment items");
  return value.map((raw) => {
    const item = raw as Record<string, unknown>;
    const productId = Number(item.productId);
    const quantity = Number(item.quantity);
    const unitPrice = Number(item.unitPrice);
    const subtotal = Number(item.subtotal);
    if (
      !Number.isInteger(productId) ||
      productId <= 0 ||
      !Number.isInteger(quantity) ||
      quantity <= 0 ||
      !Number.isFinite(unitPrice) ||
      !Number.isFinite(subtotal)
    ) {
      throw new Error("Invalid payment items");
    }
    return { productId, quantity, unitPrice, subtotal };
  });
};

const markIntentFailed = async (id: number) => {
  await prisma.paymentIntent.updateMany({
    where: { id, status: "pending" },
    data: { status: "failed" },
  });
};

const TERMINAL_FAILURE_STATUSES = [
  "CANCELED",
  "CANCELLED",
  "FULL_REFUND",
  "PARTIAL_REFUND",
  "NOT_FOUND",
];

const isTerminalFailure = (status?: string) =>
  TERMINAL_FAILURE_STATUSES.includes(String(status || "").toUpperCase());

/**
 * POST /api/payments/esewa/initiate
 * Validates the cart server-side, stores a pending payment intent and returns
 * the signed form fields the browser must POST to eSewa. The secret key never
 * leaves the server and the client cannot choose the amount.
 */
const initiateEsewaPayment = async (req: Request, res: Response) => {
  try {
    const { items, shippingAddress } = req.body as {
      items?: { productId: string | number; quantity: string | number }[];
      shippingAddress?: string;
    };

    const normalizedItems = normalizeItems(items ?? []);
    if (!normalizedItems) {
      return res.status(400).json({ message: "Invalid order items" });
    }
    if (!shippingAddress || !String(shippingAddress).trim()) {
      return res.status(400).json({ message: "Shipping address is required" });
    }

    const products = await prisma.product.findMany({
      where: { id: { in: normalizedItems.map((item) => item.productId) } },
      select: { id: true, name: true, stock: true },
    });

    if (products.length !== normalizedItems.length) {
      return res.status(400).json({ message: "One or more products no longer exist" });
    }

    const productById = new Map(products.map((product) => [product.id, product]));
    for (const item of normalizedItems) {
      const product = productById.get(item.productId);
      if (!product) {
        return res.status(400).json({ message: "One or more products no longer exist" });
      }
      if (product.stock < item.quantity) {
        return res.status(400).json({
          message: `Insufficient stock for "${product.name}" (only ${product.stock} left)`,
        });
      }
    }

    const pricingMaps = await getPricingMaps();
    const pricing = computeCartPricing(normalizedItems, pricingMaps);

    if (!Number.isFinite(pricing.total) || pricing.total <= 0) {
      return res.status(400).json({ message: "Invalid order total" });
    }

    const lineByProductId = new Map(
      pricing.lines.map((line) => [line.productId, line])
    );

    const intentItems: IntentItem[] = normalizedItems.map((item) => {
      const line = lineByProductId.get(item.productId);
      return {
        productId: item.productId,
        quantity: item.quantity,
        unitPrice: line?.unitPrice ?? 0,
        subtotal: line?.subtotal ?? 0,
      };
    });

    const transactionUuid = `TH-${Date.now()}-${randomUUID()
      .replace(/-/g, "")
      .slice(0, 10)}`;
    const { successUrl, failureUrl } = resolveRedirectUrls(req);
    const amount = Math.round(pricing.total * 100) / 100;
    const discount = Math.round(pricing.discount * 100) / 100;

    const intent = await prisma.paymentIntent.create({
      data: {
        transactionUuid,
        userId: req.user?.id as number,
        amount,
        discount,
        items: intentItems,
        shippingAddress: String(shippingAddress).trim(),
        status: "pending",
      },
    });

    const { formUrl, fields } = createEsewaForm({
      amount: intent.amount,
      transactionUuid: intent.transactionUuid,
      successUrl,
      failureUrl,
    });

    return res.status(201).json({
      transactionUuid: intent.transactionUuid,
      paymentUrl: formUrl,
      fields,
    });
  } catch (error) {
    console.error("Error initiating eSewa payment:", error);
    return res
      .status(500)
      .json({ message: "Could not start eSewa payment. Please try again." });
  }
};

/**
 * POST /api/payments/esewa/verify
 * Called by the success page with eSewa's `data` payload. The response
 * signature is verified, then the transaction is confirmed with eSewa's
 * status API. The order is created only when eSewa reports COMPLETE.
 */
const verifyEsewaPayment = async (req: Request, res: Response) => {
  try {
    const { data } = req.body as { data?: string };
    if (!data || typeof data !== "string") {
      return res.status(400).json({ message: "Missing eSewa payment data" });
    }

    let payload;
    try {
      payload = verifyEsewaCallback(data);
    } catch (error) {
      console.error("Invalid eSewa callback:", error);
      return res
        .status(400)
        .json({ message: "Invalid eSewa payment response" });
    }

    const transactionUuid = String(payload.transaction_uuid || "");
    const intent = await prisma.paymentIntent.findUnique({
      where: { transactionUuid },
    });

    if (!intent) {
      return res.status(404).json({ message: "Payment attempt not found" });
    }
    if (intent.userId !== req.user?.id) {
      return res.status(403).json({ message: "This payment does not belong to you" });
    }

    if (intent.status === "completed" && intent.orderId) {
      const existingOrder = await prisma.order.findUnique({
        where: { id: intent.orderId },
        include: ORDER_INCLUDE,
      });
      if (existingOrder) {
        return res.status(200).json(orderToClient(existingOrder));
      }
    }

    if (payload.status !== "COMPLETE") {
      if (isTerminalFailure(payload.status)) {
        await markIntentFailed(intent.id);
      }
      return res.status(400).json({
        message: `Payment was not completed (status: ${payload.status || "unknown"})`,
      });
    }

    if (Number(payload.total_amount) !== intent.amount) {
      await markIntentFailed(intent.id);
      return res.status(400).json({ message: "Payment amount mismatch" });
    }

    const statusResponse = await checkEsewaTransactionStatus({
      transactionUuid: intent.transactionUuid,
      totalAmount: formatEsewaAmount(intent.amount),
    });

    if (
      statusResponse.status !== "COMPLETE" ||
      Number(statusResponse.total_amount) !== intent.amount
    ) {
      if (
        isTerminalFailure(statusResponse.status) ||
        (statusResponse.status === "COMPLETE" &&
          Number(statusResponse.total_amount) !== intent.amount)
      ) {
        await markIntentFailed(intent.id);
      }
      return res.status(400).json({
        message: `eSewa has not confirmed this payment (status: ${
          statusResponse.status || "unknown"
        })`,
      });
    }

    const intentItems = parseIntentItems(intent.items);
    console.log("eSewa payment verified:", {
      transactionUuid: intent.transactionUuid,
      refId: statusResponse.ref_id,
      transactionCode: payload.transaction_code,
    });

    let order;
    try {
      order = await prisma.$transaction(async (tx) => {
        // Serialise concurrent verification attempts for the same intent.
        await tx.$queryRaw`SELECT "id" FROM "PaymentIntent" WHERE "id" = ${intent.id} FOR UPDATE`;

        const fresh = await tx.paymentIntent.findUnique({
          where: { id: intent.id },
        });
        if (!fresh) throw new Error("Payment attempt not found");

        if (fresh.status === "completed" && fresh.orderId) {
          const existing = await tx.order.findUnique({
            where: { id: fresh.orderId },
            include: ORDER_INCLUDE,
          });
          if (existing) return existing;
        }
        if (fresh.status !== "pending") {
          throw new Error("This payment is no longer pending");
        }

        for (const item of intentItems) {
          const result = await tx.product.updateMany({
            where: { id: item.productId, stock: { gte: item.quantity } },
            data: { stock: { decrement: item.quantity } },
          });
          if (result.count !== 1) {
            throw new Error("Insufficient stock, please contact support");
          }
        }

        const created = await tx.order.create({
          data: {
            userId: fresh.userId,
            totalPrice: fresh.amount,
            discount: fresh.discount,
            shippingAddress: fresh.shippingAddress,
            paymentMethod: "esewa",
            paymentStatus: "paid",
            orderStatus: "pending",
            items: {
              create: intentItems.map((item) => ({
                productId: item.productId,
                quantity: item.quantity,
                price: item.unitPrice,
                subtotal: item.subtotal,
              })),
            },
          },
          include: ORDER_INCLUDE,
        });

        await tx.paymentIntent.update({
          where: { id: fresh.id },
          data: { status: "completed", orderId: created.id },
        });

        // Remove only the items that were just purchased from the cart.
        const cart = await tx.cart.findUnique({
          where: { userId: fresh.userId },
          select: { id: true },
        });
        if (cart) {
          await tx.cartItem.deleteMany({
            where: {
              cartId: cart.id,
              productId: { in: intentItems.map((item) => item.productId) },
            },
          });
        }

        return created;
      });
    } catch (txError) {
      console.error("Error finalising eSewa order:", txError);
      return res.status(400).json({ message: (txError as Error).message });
    }

    return res.status(200).json(orderToClient(order));
  } catch (error) {
    console.error("Error verifying eSewa payment:", error);
    return res
      .status(500)
      .json({ message: "Could not verify eSewa payment. Please contact support." });
  }
};

/**
 * POST /api/payments/esewa/cancel
 * Optional cleanup for a pending intent. It only ever cancels a pending
 * intent; a completed payment/order is never touched. Orders are never
 * created here, so not calling this still cannot place an order.
 */
const cancelEsewaPayment = async (req: Request, res: Response) => {
  try {
    const { transactionUuid } = req.body as { transactionUuid?: string };
    if (!transactionUuid) {
      return res.status(400).json({ message: "Missing transaction id" });
    }

    const intent = await prisma.paymentIntent.findUnique({
      where: { transactionUuid: String(transactionUuid) },
    });
    if (!intent) {
      return res.status(200).json({ message: "No pending payment found" });
    }
    if (intent.userId !== req.user?.id) {
      return res.status(403).json({ message: "This payment does not belong to you" });
    }

    if (intent.status === "pending") {
      await prisma.paymentIntent.update({
        where: { id: intent.id },
        data: { status: "cancelled" },
      });
    }

    return res.status(200).json({ message: "Payment cancelled" });
  } catch (error) {
    console.error("Error cancelling eSewa payment:", error);
    return res.status(500).json({ message: "Could not cancel payment" });
  }
};

export { initiateEsewaPayment, verifyEsewaPayment, cancelEsewaPayment };
