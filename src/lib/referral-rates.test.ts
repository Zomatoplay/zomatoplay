import assert from "node:assert/strict";
import { test } from "node:test";

import {
  DEFAULT_REFERRAL_DEPTH_RATES,
  referralDepthRatesRefusal,
  resolveReferralDepthRates,
} from "./referral-rates";

test("launch rates are 8 / 5 / 2", () => {
  assert.deepEqual(DEFAULT_REFERRAL_DEPTH_RATES, [8, 5, 2]);
});

test("stored rates are used when valid, including a deliberate zero", () => {
  assert.deepEqual(resolveReferralDepthRates([10, 4.5, 0]), [10, 4.5, 0]);
});

test("missing or unusable stored rates fall back to the launch rates", () => {
  for (const stored of [undefined, null, [], [8, 5], [8, 5, 2, 1], [8, -1, 2], [8, 5, "2"], [8, 5, 99]]) {
    assert.deepEqual(resolveReferralDepthRates(stored), [8, 5, 2]);
  }
});

test("the resolver never hands out the shared default array", () => {
  const first = resolveReferralDepthRates(null);
  first[0] = 99;
  assert.deepEqual(resolveReferralDepthRates(null), [8, 5, 2]);
});

test("save validation", () => {
  assert.equal(referralDepthRatesRefusal([8, 5, 2]), null);
  assert.equal(referralDepthRatesRefusal([8.25, 5, 0]), null);
  assert.match(referralDepthRatesRefusal([8, 5]) ?? "", /VIP 1, VIP 2 and VIP 3/);
  assert.match(referralDepthRatesRefusal([8, 51, 2]) ?? "", /VIP 2/);
  assert.match(referralDepthRatesRefusal([8, 5, Number.NaN]) ?? "", /VIP 3/);
  assert.match(referralDepthRatesRefusal([8.125, 5, 2]) ?? "", /two decimal/);
});
