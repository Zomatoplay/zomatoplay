"use server";

import { revalidate } from "@/server/revalidate";

import { getUsableAccount } from "@/server/auth/account";
import { toSafeFailure } from "@/server/errors";
import { takeToken } from "@/server/rate-limit";
import {
  cancelInrDepositRequest,
  createInrDepositRequest,
  getOwnInrDepositRequest,
  submitInrPayment,
  type InrDepositRequestView,
} from "@/server/services/inr-deposits.service";
import { createInrScreenshotUploadTarget } from "@/server/storage/inr-deposit-store";
import { traceAction } from "@/server/trace-action";
import type { Actor } from "@/server/write";

/**
 * The INR half of Add funds (CLAUDE.md §31).
 *
 * The browser sends an amount it wants to pay, a method id, a request id, a
 * UTR and a screenshot key. It never sends a user id, a rate, a USDT figure or
 * a status, and nothing here credits a wallet — submitting payment details
 * makes the request `pending_verification` for an operator to check.
 */
export interface InrDepositActionResult {
  ok: boolean;
  message?: string;
  request?: InrDepositRequestView;
}

const EXPIRED = "Your session has expired. Please sign in again.";
const TOO_MANY = "Too many attempts. Please wait a few minutes and try again.";

function actorFor(account: { userId: string; fullName: string; email: string }): Actor {
  return {
    kind: "user",
    id: account.userId,
    name: account.fullName || account.email || account.userId,
    role: "agent",
  };
}

export async function createInrDepositRequestAction(input: {
  amountInr: string;
  methodId: string;
}): Promise<InrDepositActionResult> {
  const account = await getUsableAccount();
  if (!account) return { ok: false, message: EXPIRED };
  if (!takeToken(`inr-deposit-create:${account.userId}`, 10, 10 * 60 * 1000).allowed) {
    return { ok: false, message: TOO_MANY };
  }
  return traceAction(
    { name: "deposit.inr.create", actorType: "user", pipeline: "deposit" },
    async () => {
      try {
        const request = await createInrDepositRequest(
          {
            userId: account.userId,
            amountInr: String(input?.amountInr ?? ""),
            methodId: String(input?.methodId ?? ""),
          },
          actorFor(account),
        );
        revalidate("/wallet/deposit");
        return { ok: true, request };
      } catch (error) {
        return { ok: false, message: toSafeFailure(error, "Could not start the deposit. Try again.").message };
      }
    },
  );
}

/** Leaving and choosing to cancel. The request stays, as `cancelled`. */
export async function cancelInrDepositRequestAction(input: {
  requestId: string;
}): Promise<InrDepositActionResult> {
  const account = await getUsableAccount();
  if (!account) return { ok: false, message: EXPIRED };
  if (!takeToken(`inr-deposit-cancel:${account.userId}`, 20, 10 * 60 * 1000).allowed) {
    return { ok: false, message: TOO_MANY };
  }
  try {
    const cancelled = await cancelInrDepositRequest(
      { userId: account.userId, requestId: String(input?.requestId ?? "") },
      actorFor(account),
    );
    revalidate("/wallet/deposit");
    return cancelled
      ? { ok: true, message: "Deposit request cancelled." }
      : { ok: false, message: "This request can no longer be cancelled." };
  } catch (error) {
    return { ok: false, message: toSafeFailure(error, "Could not cancel the request.").message };
  }
}

/**
 * A 5-minute upload slot for the payment screenshot, under the caller's own
 * prefix. Issued only for the caller's own request while it waits for payment.
 */
export async function createInrScreenshotUploadAction(input: {
  requestId: string;
  contentType: string;
  byteSize: number;
}): Promise<{ ok: boolean; message?: string; upload?: { key: string; url: string; headers: Record<string, string> } }> {
  const account = await getUsableAccount();
  if (!account) return { ok: false, message: EXPIRED };
  if (!takeToken(`inr-deposit-upload:${account.userId}`, 20, 10 * 60 * 1000).allowed) {
    return { ok: false, message: TOO_MANY };
  }
  try {
    const request = await getOwnInrDepositRequest(account.userId, String(input?.requestId ?? ""));
    if (!request || request.status !== "awaiting_payment") {
      return { ok: false, message: "This request is no longer waiting for payment." };
    }
    const upload = await createInrScreenshotUploadTarget({
      userId: account.userId,
      contentType: String(input?.contentType ?? ""),
      byteSize: Number(input?.byteSize),
    });
    return { ok: true, upload };
  } catch (error) {
    return { ok: false, message: toSafeFailure(error, "The screenshot could not be uploaded.").message };
  }
}

export async function submitInrPaymentAction(input: {
  requestId: string;
  utr: string;
  screenshotKey?: string | null;
}): Promise<InrDepositActionResult> {
  const account = await getUsableAccount();
  if (!account) return { ok: false, message: EXPIRED };
  if (!takeToken(`inr-deposit-submit:${account.userId}`, 10, 10 * 60 * 1000).allowed) {
    return { ok: false, message: TOO_MANY };
  }
  return traceAction(
    { name: "deposit.inr.submit", actorType: "user", pipeline: "deposit" },
    async () => {
      try {
        const request = await submitInrPayment(
          {
            userId: account.userId,
            requestId: String(input?.requestId ?? ""),
            utr: String(input?.utr ?? ""),
            screenshotKey: typeof input?.screenshotKey === "string" ? input.screenshotKey : null,
          },
          actorFor(account),
        );
        revalidate("/wallet/deposit", "/wallet");
        return { ok: true, request };
      } catch (error) {
        return {
          ok: false,
          message: toSafeFailure(error, "Your payment details were not submitted. Try again.").message,
        };
      }
    },
  );
}
