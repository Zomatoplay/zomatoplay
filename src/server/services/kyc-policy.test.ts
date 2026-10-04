import assert from "node:assert/strict";
import { describe, test } from "node:test";

import {
  kycFileRefusal,
  MAX_KYC_FILE_BYTES,
  MAX_REPORTED_ATTEMPTS,
  kycFileReferencesRefusal,
  photoOutcome,
  sanitizeUploadReport,
} from "./kyc-policy";

const both = {
  documentPath: "kyc/usr_1/document/a",
  documentFileName: "aadhaar.jpg",
  selfiePath: "kyc/usr_1/selfie/b",
  selfieFileName: "selfie.jpg",
};

describe("KYC uploads are optional, but a referenced file must be real", () => {
  test("both, either, or neither file is accepted", () => {
    assert.equal(kycFileReferencesRefusal(both), null);
    assert.equal(kycFileReferencesRefusal({}), null);
    assert.equal(kycFileReferencesRefusal({ documentPath: both.documentPath, documentFileName: "a.jpg" }), null);
    assert.equal(kycFileReferencesRefusal({ selfiePath: both.selfiePath, selfieFileName: "s.jpg" }), null);
  });

  test("half a reference is a file that never uploaded, and is refused", () => {
    // A filename with no key is a file the screen showed and nothing uploaded.
    assert.match(kycFileReferencesRefusal({ ...both, documentPath: "  " }) ?? "", /identity document/i);
    assert.match(kycFileReferencesRefusal({ ...both, documentFileName: "" }) ?? "", /identity document/i);
    assert.match(kycFileReferencesRefusal({ ...both, selfiePath: null }) ?? "", /live photo/i);
    assert.match(kycFileReferencesRefusal({ ...both, selfieFileName: undefined }) ?? "", /live photo/i);
  });

  test("one object cannot stand in for both", () => {
    assert.match(
      kycFileReferencesRefusal({ ...both, selfiePath: both.documentPath }) ?? "",
      /separate photo/i,
    );
  });
});

describe("KYC file type and size", () => {
  test("a document may be a photo or a PDF", () => {
    for (const contentType of ["image/jpeg", "image/png", "image/webp", "image/heic", "application/pdf"]) {
      assert.equal(kycFileRefusal("document", { contentType, byteSize: 1000 }), null, contentType);
    }
  });

  test("a live photo must be an image", () => {
    assert.equal(kycFileRefusal("selfie", { contentType: "image/jpeg", byteSize: 1000 }), null);
    assert.match(
      kycFileRefusal("selfie", { contentType: "application/pdf", byteSize: 1000 }) ?? "",
      /must be a photo/i,
    );
  });

  test("unknown types are refused", () => {
    for (const contentType of ["", "text/html", "image/svg+xml", "application/octet-stream"]) {
      assert.notEqual(kycFileRefusal("document", { contentType, byteSize: 1000 }), null, contentType);
    }
  });

  test("empty, non-numeric and oversized files are refused; the limit itself is allowed", () => {
    assert.match(kycFileRefusal("document", { contentType: "image/jpeg", byteSize: 0 }) ?? "", /empty/i);
    assert.match(kycFileRefusal("document", { contentType: "image/jpeg", byteSize: Number.NaN }) ?? "", /empty/i);
    assert.equal(
      kycFileRefusal("document", { contentType: "image/jpeg", byteSize: MAX_KYC_FILE_BYTES }),
      null,
    );
    assert.match(
      kycFileRefusal("selfie", { contentType: "image/jpeg", byteSize: MAX_KYC_FILE_BYTES + 1 }) ?? "",
      /larger than 10 MB/i,
    );
  });
});

describe("photo upload outcomes: a storage failure never loses the submission", () => {
  const now = new Date("2026-10-05T10:00:00.000Z");

  test("only a server-verified object is stored", () => {
    const report = sanitizeUploadReport({ attempts: [{ at: now.toISOString(), ok: true }] }, now);
    assert.equal(photoOutcome(report, true).status, "stored");
    // The browser saying "ok" is not proof: no verified object, not stored.
    assert.equal(photoOutcome(report, null).status, "failed");
  });

  test("a failed browser upload is recorded with its reason and attempts", () => {
    const report = sanitizeUploadReport(
      {
        attempts: [
          { at: "2026-10-05T09:58:00.000Z", ok: false, stage: "put", httpStatus: 0, reference: "abc-123" },
          { at: "2026-10-05T09:59:00.000Z", ok: false, stage: "timeout" },
        ],
        replaced: 1,
      },
      now,
    );
    const outcome = photoOutcome(report, null);
    assert.equal(outcome.status, "failed");
    assert.match(outcome.reason ?? "", /timed out/);
    assert.equal(outcome.attempts.length, 2);
    assert.equal(outcome.attempts[0].reference, "abc-123");
    assert.match(outcome.attempts[0].hint ?? "", /CORS/);
    assert.equal(outcome.replaced, 1);
  });

  test("an upload the server could not verify is failed, with the server's reason", () => {
    const report = sanitizeUploadReport({ attempts: [{ ok: true }] }, now);
    const outcome = photoOutcome(report, "The photo could not be found.");
    assert.equal(outcome.status, "failed");
    assert.match(outcome.reason ?? "", /could not be found/);
  });

  test("nothing attempted is not provided", () => {
    assert.equal(photoOutcome(sanitizeUploadReport(undefined, now), null).status, "not_provided");
  });

  test("the browser's report is bounded and cleaned", () => {
    const report = sanitizeUploadReport(
      {
        attempts: Array.from({ length: 50 }, () => ({
          at: "2099-01-01T00:00:00.000Z",
          ok: false,
          httpStatus: 403,
          reference: "<script>",
          extra: "ignored",
        })),
        replaced: 10_000,
      },
      now,
    );
    assert.equal(report.attempts.length, MAX_REPORTED_ATTEMPTS);
    assert.equal(report.attempts[0].at, now.toISOString(), "a future time is clamped to now");
    assert.equal(report.attempts[0].reference, null, "a malformed reference is dropped");
    assert.match(report.attempts[0].hint ?? "", /HTTP 403/);
    assert.equal(report.replaced, 99);
    assert.deepEqual(Object.keys(report.attempts[0]).sort(), ["at", "hint", "outcome", "reference"]);
  });
});
