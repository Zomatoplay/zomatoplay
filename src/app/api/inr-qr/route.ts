import type { NextRequest } from "next/server";

import { requirePermission } from "@/server/admin/session";
import { getUsableAccount } from "@/server/auth/account";
import { describeError, recordPipelineEvent } from "@/server/observability";
import {
  findInrMethodQrKey,
  findOwnInrRequestQrKey,
} from "@/server/services/inr-deposits.service";
import { readInrImage } from "@/server/storage/inr-deposit-store";

export const dynamic = "force-dynamic";

/**
 * A payment QR code, read from private S3 and served from our own origin
 * (the reason `/api/avatar` exists: the browser never reads the bucket).
 *
 *   ?request=INR-…  the QR on the signed-in customer's OWN request — the
 *                   snapshot taken when they made it, so an operator replacing
 *                   the image later does not change what they were told.
 *   ?method=inrpm_… an operator previewing a method; needs `deposits: view`.
 *
 * Neither parameter is trusted: ownership and permission are checked here, and
 * the key is always read from the database, never from the URL.
 */
export async function GET(request: NextRequest): Promise<Response> {
  const requestId = request.nextUrl.searchParams.get("request");
  const methodId = request.nextUrl.searchParams.get("method");

  let key: string | null = null;
  if (requestId) {
    const account = await getUsableAccount().catch(() => null);
    if (!account) return notFound();
    key = await findOwnInrRequestQrKey(account.userId, requestId).catch(() => null);
  } else if (methodId) {
    const operator = await requirePermission("deposits", "view").catch(() => null);
    if (!operator) return notFound();
    key = await findInrMethodQrKey(methodId).catch(() => null);
  }
  if (!key) return notFound();

  try {
    const { body, contentType } = await readInrImage(key);
    return new Response(Buffer.from(body), {
      headers: {
        "Content-Type": contentType,
        // The key is immutable (a new upload is a new key), but whether this
        // caller may see it is per-session — never a shared cache.
        "Cache-Control": "private, max-age=3600",
        "X-Content-Type-Options": "nosniff",
      },
    });
  } catch (error) {
    recordPipelineEvent({
      pipeline: "deposit",
      operation: "deposit.inr.qr_read_failed",
      status: "failed",
      message: "An INR payment QR code could not be read from storage",
      errorMessage: describeError(error),
    });
    return notFound();
  }
}

function notFound(): Response {
  return new Response(null, { status: 404, headers: { "Cache-Control": "no-store" } });
}
