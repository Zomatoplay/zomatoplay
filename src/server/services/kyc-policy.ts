import "server-only";

/**
 * What a verification submission must carry.
 *
 * PHOTOS ARE REQUIRED INPUT, STORAGE IS NOT A GATE (client decision, 2026-10)
 * ---------------------------------------------------------------------------
 * A submission is the person's declared details (name, date of birth, the
 * document type and number) from an account with a verified mobile number,
 * plus a document photo and a live photo whenever a document store is
 * configured. A photo that fails to reach storage does not fail the
 * submission — see "Photo upload outcomes" below. What is never optional is
 * honesty about the files: a file
 * that is referenced must be a real upload — a key and a filename, distinct
 * from the other file, verified in storage — and a case without files is
 * labelled as such to the reviewer and to the customer. Submitting never
 * verifies anybody; only a reviewer's approval does.
 *
 * The rules are pure functions so they are tested directly
 * (`kyc-policy.test.ts`), and they are applied twice: by the server action,
 * against what the browser *claimed*, and again by `submitKyc`, against what
 * storage *recorded* — so a caller that skips the action still cannot write a
 * case with a missing or wrong-kind file.
 *
 * WHAT THESE RULES DO NOT DO
 * --------------------------
 * - Decide that a file is genuine. That is the reviewer's job (and, later, a
 *   provider's). `liveness_check_passed` stays false — nothing here performs a
 *   liveness check, so nothing here may claim one passed (CLAUDE.md §23).
 * - Trust the browser. Sizes and types are taken from storage after upload
 *   (`verifyOwnKycUpload`); the claim is only the cheap first refusal.
 */

/** 10 MB — the presigned upload's signed limit. */
export const MAX_KYC_FILE_BYTES = 10 * 1024 * 1024;

const IMAGE_TYPES = ["image/jpeg", "image/png", "image/webp", "image/heic", "image/heif"] as const;

/** A document may be a photo or a scanned PDF. */
export const KYC_DOCUMENT_TYPES: readonly string[] = [...IMAGE_TYPES, "application/pdf"];

/** A selfie is a photograph. A PDF of a face is not a live capture. */
export const KYC_SELFIE_TYPES: readonly string[] = IMAGE_TYPES;

export type KycFileKind = "document" | "selfie";

export interface KycFileFacts {
  contentType: string;
  byteSize: number;
}

/**
 * Why a stored (or claimed) file is not acceptable as `kind`, or null.
 *
 * Used for both halves: the browser's claim before any storage call, and the
 * object's real metadata afterwards.
 */
export function kycFileRefusal(kind: KycFileKind, file: KycFileFacts): string | null {
  const label = kind === "document" ? "identity document" : "live photo";
  if (!Number.isFinite(file.byteSize) || file.byteSize <= 0) {
    return `Your ${label} is empty. Take or choose it again.`;
  }
  if (file.byteSize > MAX_KYC_FILE_BYTES) {
    return `Your ${label} is larger than 10 MB.`;
  }
  const allowed = kind === "document" ? KYC_DOCUMENT_TYPES : KYC_SELFIE_TYPES;
  if (!allowed.includes(file.contentType)) {
    return kind === "document"
      ? "Your identity document must be a photo (JPG, PNG, WebP, HEIC) or a PDF."
      : "Your live photo must be a photo (JPG, PNG, WebP or HEIC).";
  }
  return null;
}

/**
 * Why a submission's (optional) file references are malformed, or null.
 *
 * Each file is optional, but a reference is a storage key PLUS a filename:
 * half of one means a file the screen showed and nothing uploaded, which is
 * refused rather than silently dropped. One object can never stand in for
 * both files.
 */
export function kycFileReferencesRefusal(input: {
  documentPath?: string | null;
  documentFileName?: string | null;
  selfiePath?: string | null;
  selfieFileName?: string | null;
}): string | null {
  const documentKey = input.documentPath?.trim() ?? "";
  const selfieKey = input.selfiePath?.trim() ?? "";
  if (Boolean(documentKey) !== Boolean(input.documentFileName?.trim())) {
    return "Your identity document did not finish uploading. Upload it again or remove it.";
  }
  if (Boolean(selfieKey) !== Boolean(input.selfieFileName?.trim())) {
    return "Your live photo did not finish uploading. Take it again or remove it.";
  }
  if (documentKey && documentKey === selfieKey) {
    return "Your live photo must be a separate photo from your document.";
  }
  return null;
}

/* -------------------------------------------------------------------------- */
/* Photo upload outcomes (client decision, 2026-10)                            */
/* -------------------------------------------------------------------------- */

/**
 * The document photo and the live photo are REQUIRED INPUT, but a storage
 * failure must not fail the submission: the declared details are recorded,
 * the customer is told it was submitted, and the reviewer sees which photo is
 * missing and why. These functions turn the browser's account of its upload
 * attempts — diagnostic only, never proof — plus the server's own
 * verification into what is stored on the case (`kyc_submissions.
 * photo_uploads`). Only a server-verified object is ever `stored`.
 */

/** One attempt as the browser reports it. */
export interface KycUploadAttemptInput {
  at?: unknown;
  ok?: unknown;
  stage?: unknown;
  httpStatus?: unknown;
  reference?: unknown;
}

export interface KycUploadReportInput {
  attempts?: unknown;
  replaced?: unknown;
}

export interface KycPhotoAttempt {
  at: string;
  outcome: "stored" | "failed";
  hint: string | null;
  reference: string | null;
}

export interface KycPhotoOutcome {
  status: "stored" | "failed" | "not_provided";
  reason: string | null;
  attempts: KycPhotoAttempt[];
  replaced: number;
}

/** Bounds on what a browser may write into the case. */
export const MAX_REPORTED_ATTEMPTS = 10;
const MAX_REPLACED = 99;

/** An operator-readable reason for one failed browser attempt. */
export function uploadFailureHint(stage: unknown, httpStatus: unknown): string {
  const status = Number.isInteger(httpStatus) ? Number(httpStatus) : 0;
  if (stage === "prepare") return "The upload could not be started (storage slot refused).";
  if (stage === "timeout") return "The upload timed out on the customer's connection.";
  if (status === 0) {
    return "The browser could not reach storage (network failure, or the bucket's CORS rule).";
  }
  return `Storage refused the upload (HTTP ${status}).`;
}

/** The browser's attempts, bounded and reduced to known fields. */
export function sanitizeUploadReport(raw: unknown, now: Date): {
  attempts: KycPhotoAttempt[];
  replaced: number;
} {
  const report = (raw && typeof raw === "object" ? raw : {}) as KycUploadReportInput;
  const list = Array.isArray(report.attempts) ? report.attempts : [];
  const attempts = list.slice(-MAX_REPORTED_ATTEMPTS).map((item): KycPhotoAttempt => {
    const attempt = (item && typeof item === "object" ? item : {}) as KycUploadAttemptInput;
    const at = typeof attempt.at === "string" && !Number.isNaN(Date.parse(attempt.at))
      ? new Date(Math.min(Date.parse(attempt.at), now.getTime())).toISOString()
      : now.toISOString();
    const ok = attempt.ok === true;
    const reference =
      typeof attempt.reference === "string" && /^[A-Za-z0-9_-]{1,64}$/.test(attempt.reference)
        ? attempt.reference
        : null;
    return {
      at,
      outcome: ok ? "stored" : "failed",
      hint: ok ? null : uploadFailureHint(attempt.stage, attempt.httpStatus),
      reference: ok ? null : reference,
    };
  });
  const replaced = Number.isInteger(report.replaced)
    ? Math.min(Math.max(Number(report.replaced), 0), MAX_REPLACED)
    : 0;
  return { attempts, replaced };
}

/**
 * The stored outcome for one photo.
 *
 * `verified`: the server confirmed the object (true), refused it with a reason
 * (string), or there was no object to check (null).
 */
export function photoOutcome(
  report: { attempts: KycPhotoAttempt[]; replaced: number },
  verified: true | string | null,
): KycPhotoOutcome {
  const lastFailure = [...report.attempts].reverse().find((a) => a.outcome === "failed");
  if (verified === true) {
    return { status: "stored", reason: null, ...report };
  }
  if (typeof verified === "string") {
    return {
      status: "failed",
      reason: `Uploaded, but the server could not verify it: ${verified}`,
      ...report,
    };
  }
  if (report.attempts.length > 0) {
    return {
      status: "failed",
      reason: lastFailure?.hint ?? "The photo did not reach storage.",
      ...report,
    };
  }
  return { status: "not_provided", reason: null, ...report };
}
