// Founding-member pay-now: same $49.99 price, no trial, and it must not replace the 30-day trial path.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("path");
const O = require("../.tmp-test/lib/offer.js");

const read = (rel) => fs.readFileSync(path.join(__dirname, "..", rel), "utf8");

test("founding plan is pay-now and is not the dormant coupon offer", () => {
  assert.equal(O.FOUNDING_PLAN, "founding");
  assert.equal(O.isFoundingPlan("founding"), true);
  assert.equal(O.isFoundingPlan("founder"), false);
  assert.equal(O.isFoundingPlan("trial"), false);
  assert.equal(O.isFoundingPlan(undefined), false);
  assert.equal(O.TRIAL_DAYS, 30);
});

test("checkout founding session has no trial and returns before the coupon path", () => {
  const s = read("app/api/checkout/route.ts");
  const start = s.indexOf("if (isFoundingPlan(body?.plan))");
  const end = s.indexOf("let session");
  assert.ok(start > 0 && end > start);
  const block = s.slice(start, end);
  assert.match(block, /offer: "founding"/);
  assert.match(block, /payment_method_collection: "always"/);
  assert.match(block, /plan=founding/);
  assert.match(block, /return NextResponse.json\(\{ url: paid.url \}\)/);
  assert.doesNotMatch(block, /trial_period_days/);
  assert.doesNotMatch(block, /FOUNDER_TRIAL|founderCouponId|payment_method_types/);
  // The free-trial session is unchanged.
  assert.match(s, /trial_period_days: founder \? FOUNDER_TRIAL_DAYS : TRIAL_DAYS/);
  assert.match(s, /payment_method_collection: "if_required"/);
  assert.match(s, /missing_payment_method: "cancel"/);
});

test("signup and homepage link the shareable founding URL in English and Spanish", () => {
  const login = read("app/login/LoginClient.tsx");
  const page = read("app/login/page.tsx");
  const home = read("app/HomeClient.tsx");
  assert.match(page, /isFoundingPlan\(q\.plan\)/);
  assert.match(page, /initialPlan/);
  assert.match(login, /plan=founding/);
  assert.match(login, /Founding member: start today at \$\{LIST_PRICE\}\/mo/);
  assert.match(login, /Miembro fundador: empiece hoy a \$\{LIST_PRICE\}\/mes/);
  assert.match(login, /La aplicación está en inglés por ahora/);
  assert.match(login, /plan: "founding"/);
  // Trial signup still sends the original body when pay-now is off.
  assert.match(login, /\{ email: cleanEmail, utm: firstTouch \}/);
  assert.match(home, /\/login\?mode=signup&plan=founding/);
  assert.match(home, /Founding member: start today at \$49\.99\/mo/);
  assert.match(home, /const lang = "en" as const/);
  const foundingCopy = [
    ...login.match(/Founding member:[^`"]+|Miembro fundador:[^`"]+/g) || [],
    ...home.match(/Founding member:[^<"']+/g) || [],
  ];
  assert.ok(foundingCopy.length >= 3, foundingCopy.join(" | "));
  for (const line of foundingCopy) assert.doesNotMatch(line, /lead|website|testimonial|Spanish voice|#1/i, line);
});

test("webhook records the subscription status and treats a paid first invoice as active", () => {
  const s = read("app/api/webhooks/stripe/route.ts");
  assert.match(s, /status: subscription\.status/);
  assert.match(s, /checkout\.session\.completed/);
  assert.match(s, /checkout\.session\.async_payment_succeeded/);
  assert.match(s, /subscription_create" && \(invoice\.amount_paid \?\? 0\) > 0/);
  assert.match(s, /offer === "founding"/);
  const paid = s.slice(s.indexOf('case "invoice.payment_succeeded"'));
  assert.match(paid, /\.eq\("stripe_subscription_id", subId\)/);
  assert.doesNotMatch(paid, /stripe_customer_id/);
});
