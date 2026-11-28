import { createHmac, timingSafeEqual } from "crypto";

export type EsewaFormFields = {
  amount: string;
  tax_amount: string;
  product_service_charge: string;
  product_delivery_charge: string;
  total_amount: string;
  transaction_uuid: string;
  product_code: string;
  success_url: string;
  failure_url: string;
  signed_field_names: string;
  signature: string;
};

export type EsewaCallbackPayload = {
  transaction_code?: string;
  status?: string;
  total_amount?: string;
  transaction_uuid?: string;
  product_code?: string;
  signed_field_names?: string;
  signature?: string;
  [key: string]: unknown;
};

export type EsewaStatusResponse = {
  product_code?: string;
  transaction_uuid?: string;
  total_amount?: number | string;
  status?: string;
  ref_id?: string;
};

const TEST_PRODUCT_CODE = "EPAYTEST";
const TEST_SECRET_KEY = "8gBm/:&EnhH.1/q";
const SIGNED_FIELD_NAMES = "total_amount,transaction_uuid,product_code";

const ESEWA_FORM_URL_TEST = "https://rc-epay.esewa.com.np/api/epay/main/v2/form";
const ESEWA_FORM_URL_LIVE = "https://epay.esewa.com.np/api/epay/main/v2/form";
const ESEWA_STATUS_URL_TEST = "https://rc.esewa.com.np/api/epay/transaction/status/";
const ESEWA_STATUS_URL_LIVE = "https://epay.esewa.com.np/api/epay/transaction/status/";

const isProduction = () =>
  (process.env.ESEWA_ENV || "test").toLowerCase() === "production";

export const getEsewaConfig = () => ({
  productCode: process.env.ESEWA_PRODUCT_CODE || TEST_PRODUCT_CODE,
  secretKey: process.env.ESEWA_SECRET_KEY || TEST_SECRET_KEY,
  formUrl:
    process.env.ESEWA_FORM_URL ||
    (isProduction() ? ESEWA_FORM_URL_LIVE : ESEWA_FORM_URL_TEST),
  statusUrl:
    process.env.ESEWA_STATUS_URL ||
    (isProduction() ? ESEWA_STATUS_URL_LIVE : ESEWA_STATUS_URL_TEST),
});

/**
 * eSewa expects the amount exactly as posted. Keep a single canonical
 * formatting helper so the signature, form and status check always match.
 */
export const formatEsewaAmount = (amount: number): string => {
  const rounded = Math.round(amount * 100) / 100;
  return rounded.toFixed(2);
};

export const signEsewaMessage = (message: string, secretKey: string): string =>
  createHmac("sha256", secretKey).update(message).digest("base64");

const buildSignedMessage = (
  fields: Record<string, unknown>,
  signedFieldNames: string[]
): string => signedFieldNames.map((name) => `${name}=${String(fields[name] ?? "")}`).join(",");

export const createEsewaForm = (params: {
  amount: number;
  transactionUuid: string;
  successUrl: string;
  failureUrl: string;
}): { formUrl: string; fields: EsewaFormFields } => {
  const { productCode, secretKey, formUrl } = getEsewaConfig();
  const totalAmount = formatEsewaAmount(params.amount);

  const fields: EsewaFormFields = {
    amount: totalAmount,
    tax_amount: "0",
    product_service_charge: "0",
    product_delivery_charge: "0",
    total_amount: totalAmount,
    transaction_uuid: params.transactionUuid,
    product_code: productCode,
    success_url: params.successUrl,
    failure_url: params.failureUrl,
    signed_field_names: SIGNED_FIELD_NAMES,
    signature: "",
  };

  fields.signature = signEsewaMessage(
    buildSignedMessage(fields, SIGNED_FIELD_NAMES.split(",")),
    secretKey
  );

  return { formUrl, fields };
};

const decodeBase64Json = (data: string): EsewaCallbackPayload => {
  // URLSearchParams turns "+" into a space; restore it before base64 decoding.
  const normalized = data.replace(/ /g, "+");
  const json = Buffer.from(normalized, "base64").toString("utf8");
  const parsed = JSON.parse(json);
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("Invalid eSewa response");
  }
  return parsed as EsewaCallbackPayload;
};

const safeCompare = (a: string, b: string): boolean => {
  const aBuffer = Buffer.from(a);
  const bBuffer = Buffer.from(b);
  if (aBuffer.length !== bBuffer.length) return false;
  return timingSafeEqual(aBuffer, bBuffer);
};

/**
 * Decodes the `data` query param from eSewa's redirect and verifies the
 * signature eSewa attached to it. This proves the payload was produced by
 * eSewa, but it is still only a hint: the status API is the source of truth.
 */
export const verifyEsewaCallback = (data: string): EsewaCallbackPayload => {
  const { secretKey, productCode } = getEsewaConfig();
  const payload = decodeBase64Json(data);

  const signedFieldNames = String(payload.signed_field_names || "")
    .split(",")
    .map((name) => name.trim())
    .filter(Boolean);

  const requiredFields = [
    "status",
    "total_amount",
    "transaction_uuid",
    "product_code",
  ];
  if (!requiredFields.every((name) => signedFieldNames.includes(name))) {
    throw new Error("eSewa response is missing required signed fields");
  }

  const expectedSignature = signEsewaMessage(
    buildSignedMessage(payload, signedFieldNames),
    secretKey
  );

  if (!payload.signature || !safeCompare(expectedSignature, String(payload.signature))) {
    throw new Error("Invalid eSewa response signature");
  }

  if (payload.product_code !== productCode) {
    throw new Error("eSewa product code mismatch");
  }

  return payload;
};

export const checkEsewaTransactionStatus = async (params: {
  transactionUuid: string;
  totalAmount: string;
}): Promise<EsewaStatusResponse> => {
  const { productCode, statusUrl } = getEsewaConfig();
  const url = new URL(statusUrl);
  url.searchParams.set("product_code", productCode);
  url.searchParams.set("total_amount", params.totalAmount);
  url.searchParams.set("transaction_uuid", params.transactionUuid);

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 15000);

  try {
    const response = await fetch(url, {
      method: "GET",
      headers: { Accept: "application/json" },
      signal: controller.signal,
    });

    if (!response.ok) {
      throw new Error(`eSewa status check failed (${response.status})`);
    }

    return (await response.json()) as EsewaStatusResponse;
  } finally {
    clearTimeout(timeout);
  }
};
