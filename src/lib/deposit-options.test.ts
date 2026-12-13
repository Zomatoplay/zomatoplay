import assert from "node:assert/strict";
import { test } from "node:test";

import {
  DEFAULT_DEPOSIT_OPTIONS,
  customerCurrencyModeFor,
  depositOptionsRefusal,
  inrForUsdtShortfall,
  normaliseInrPaymentMethod,
  parseInrAmount,
  parseUtr,
  resolveDepositOptions,
} from "./deposit-options";

/**
 * Deposit options and INR input rules — shared by the CRM form, the customer
 * screen and the server actions, so each rule is tested once, here.
 */

test("nothing stored means USDT on, INR off — deploying changes nothing", () => {
  for (const stored of [null, undefined, "x", 3, {}]) {
    const options = resolveDepositOptions(stored);
    assert.equal(options.usdtEnabled, true);
    assert.equal(options.inrEnabled, false);
  }
  assert.deepEqual(
    DEFAULT_DEPOSIT_OPTIONS.inrPresets.map((p) => p.amount),
    [100, 200, 500, 1000, 2000],
  );
});

test("stored values are honoured and junk presets dropped", () => {
  const options = resolveDepositOptions({
    usdtEnabled: false,
    inrEnabled: true,
    inrPresets: [{ amount: 300, visible: false }, { amount: -5 }, { amount: 1.5 }, null, { amount: 750 }],
  });
  assert.equal(options.usdtEnabled, false);
  assert.equal(options.inrEnabled, true);
  assert.deepEqual(options.inrPresets, [
    { amount: 300, visible: false },
    { amount: 750, visible: true },
  ]);
});

test("display mode: INR only exactly when INR is on and USDT is off", () => {
  const mode = (usdtEnabled: boolean, inrEnabled: boolean) =>
    customerCurrencyModeFor({ usdtEnabled, inrEnabled, inrPresets: [] });
  assert.equal(mode(false, true), "inr");
  assert.equal(mode(true, true), "usdt_inr");
  assert.equal(mode(true, false), "usdt_inr");
  assert.equal(mode(false, false), "usdt_inr");
});

test("saving refuses malformed options", () => {
  const ok = { usdtEnabled: true, inrEnabled: true, inrPresets: [{ amount: 100, visible: true }] };
  assert.equal(depositOptionsRefusal(ok), null);
  assert.equal(depositOptionsRefusal({ ...ok, inrPresets: [] }), null);
  assert.ok(depositOptionsRefusal(null));
  assert.ok(depositOptionsRefusal({ ...ok, usdtEnabled: "yes" }));
  assert.ok(depositOptionsRefusal({ ...ok, inrPresets: [{ amount: 0, visible: true }] }));
  assert.ok(depositOptionsRefusal({ ...ok, inrPresets: [{ amount: 99.5, visible: true }] }));
  assert.ok(depositOptionsRefusal({ ...ok, inrPresets: [{ amount: 2_000_000, visible: true }] }));
  assert.ok(depositOptionsRefusal({ ...ok, inrPresets: [{ amount: 100 }] }));
  assert.ok(
    depositOptionsRefusal({
      ...ok,
      inrPresets: [
        { amount: 100, visible: true },
        { amount: 100, visible: false },
      ],
    }),
  );
  assert.ok(
    depositOptionsRefusal({
      ...ok,
      inrPresets: Array.from({ length: 13 }, (_, i) => ({ amount: i + 1, visible: true })),
    }),
  );
});

test("INR amounts: positive, at most two decimals, within the cap", () => {
  assert.equal(parseInrAmount("500"), "500");
  assert.equal(parseInrAmount(" 1500.50 "), "1500.50");
  assert.equal(parseInrAmount("0500"), "500");
  assert.equal(parseInrAmount(1000), "1000");
  for (const bad of ["", "0", "0.5", "-10", "1e3", "10.123", "abc", "10000000", "1,000"]) {
    assert.equal(parseInrAmount(bad), null, bad);
  }
});

test("UTR: letters and digits, separators dropped, upper-cased", () => {
  assert.equal(parseUtr("412345678901"), "412345678901");
  assert.equal(parseUtr(" 4123 4567-8901 "), "412345678901");
  assert.equal(parseUtr("n12345abc"), "N12345ABC");
  for (const bad of ["", "12345", "a".repeat(31), "1234567<script>", null, 123456789012]) {
    assert.equal(parseUtr(bad), null, String(bad));
  }
});

test("an investment shortfall becomes whole rupees that cover it", () => {
  // 49.80 USDT at ₹100.40 = ₹4,999.92 → ₹5,000.
  assert.equal(inrForUsdtShortfall(49.8, 100.4), 5000);
  // Exact stays exact (no float drift adds a rupee).
  assert.equal(inrForUsdtShortfall(10, 100.4), 1004);
  assert.equal(inrForUsdtShortfall(0.001, 100), 1);
  assert.equal(inrForUsdtShortfall(0, 100), null);
  assert.equal(inrForUsdtShortfall(10, 0), null);
  assert.equal(inrForUsdtShortfall(Number.NaN, 100), null);
});

test("payment methods are validated per type and keep only their own fields", () => {
  const upi = normaliseInrPaymentMethod({
    label: "Main UPI",
    type: "upi",
    upiId: "business@okaxis",
    accountNumber: "123456789",
  });
  assert.ok(upi.ok);
  if (upi.ok) {
    assert.equal(upi.value.upiId, "business@okaxis");
    assert.equal(upi.value.accountNumber, null, "a UPI method carries no bank fields");
  }

  const bank = normaliseInrPaymentMethod({
    label: "Bank transfer",
    type: "bank",
    accountHolderName: "Zomato Play Pvt Ltd",
    bankName: "State Bank of India",
    accountNumber: "1234 5678 9012",
    ifsc: "sbin0001234",
    upiId: "stale@upi",
  });
  assert.ok(bank.ok);
  if (bank.ok) {
    assert.equal(bank.value.accountNumber, "123456789012");
    assert.equal(bank.value.ifsc, "SBIN0001234");
    assert.equal(bank.value.upiId, null, "a bank method carries no UPI ID");
  }

  const qr = normaliseInrPaymentMethod({ label: "QR", type: "qr" });
  assert.ok(qr.ok, "a QR-only method needs no UPI ID (its image is checked by the service)");

  for (const bad of [
    { label: "x", type: "upi", upiId: "a@b" },
    { label: "UPI", type: "upi", upiId: "not-an-id" },
    { label: "UPI + QR", type: "upi_qr", upiId: "" },
    { label: "Bank", type: "bank", accountHolderName: "A B", bankName: "SBI", accountNumber: "12", ifsc: "SBIN0001234" },
    { label: "Bank", type: "bank", accountHolderName: "A B", bankName: "SBI", accountNumber: "123456", ifsc: "SBIN1234" },
    { label: "Cash", type: "cash" },
  ] as const) {
    // The cast is the point: the server receives whatever a client sends.
    const result = normaliseInrPaymentMethod(bad as unknown as Parameters<typeof normaliseInrPaymentMethod>[0]);
    assert.equal(result.ok, false, JSON.stringify(bad));
  }
});
