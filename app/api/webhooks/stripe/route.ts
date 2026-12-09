import { NextResponse } from "next/server";
import Stripe from "stripe";
import { createClient } from "@supabase/supabase-js";
import { EMAIL_FROM } from "../../../lib/email";

export async function POST(request) {
  const stripe = new Stripe(process.env.STRIPE_SECRET_KEY!, {
    apiVersion: "2025-02-24.acacia",
  });
  const supabase = createClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.SUPABASE_SERVICE_ROLE_KEY!
  );
  const body = await request.text();
  const signature = request.headers.get("stripe-signature");

  if (!signature) {
    return NextResponse.json({ error: "Missing stripe-signature header" }, { status: 400 });
  }

  let event;
  try {
    event = stripe.webhooks.constructEvent(body, signature, process.env.STRIPE_WEBHOOK_SECRET!);
  } catch (err) {
    return NextResponse.json({ error: "Invalid signature" }, { status: 400 });
  }

  const notifyOwner = async (subject: string, html: string) => {
    if (!process.env.RESEND_API_KEY) return;
    await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${process.env.RESEND_API_KEY}` },
      body: JSON.stringify({
        from: EMAIL_FROM,
        to: "Rmetzgar@REMVentures.Tech",
        subject,
        html,
      }),
    }).catch(() => {}); // never block webhook response
  };

  // Writes the Stripe subscription status (trialing or active) onto public.subscriptions.
  // Pay-now founding checkouts have no trial, so Stripe's status is "active" once the first invoice is paid.
  const syncSubscription = async (subscription: Stripe.Subscription, notify: boolean) => {
    const customerId = typeof subscription.customer === "string" ? subscription.customer : subscription.customer.id;
    const customerRaw = await stripe.customers.retrieve(customerId);
    const email = customerRaw.deleted ? null : (customerRaw as Stripe.Customer).email;

    if (notify) {
      const trialEnd = subscription.trial_end
        ? new Date(subscription.trial_end * 1000).toLocaleDateString("en-US", { timeZone: "America/New_York", month: "long", day: "numeric", year: "numeric" })
        : null;
      const paidNow = subscription.metadata?.offer === "founding";
      await notifyOwner(
        `🎉 New StackedWork subscriber — ${email}`,
        `<div style="font-family:sans-serif;max-width:500px">
          <h2 style="color:#132440">New Subscriber!</h2>
          <p><strong>Email:</strong> ${email}</p>
          <p><strong>Status:</strong> ${subscription.status}</p>
          ${paidNow ? `<p><strong>Plan:</strong> Founding member — paid today, no trial.</p>` : ""}
          ${trialEnd ? `<p><strong>Trial ends:</strong> ${trialEnd}</p>` : ""}
          <p style="margin-top:24px;color:#666">Reach out within 24 hours to get them set up.</p>
        </div>`
      );
    }

    const { error: upsertErr } = await supabase.from("subscriptions").upsert({
      stripe_customer_id: customerId,
      stripe_subscription_id: subscription.id,
      email,
      status: subscription.status,
      plan: "base",
      price_id: subscription.items.data[0]?.price.id,
      current_period_start: new Date(subscription.current_period_start * 1000).toISOString(),
      current_period_end: new Date(subscription.current_period_end * 1000).toISOString(),
      trial_end: subscription.trial_end ? new Date(subscription.trial_end * 1000).toISOString() : null,
      cancel_at: subscription.cancel_at ? new Date(subscription.cancel_at * 1000).toISOString() : null,
      updated_at: new Date().toISOString(),
    }, { onConflict: "stripe_subscription_id" });
    // Previously ignored. Surface it in Vercel logs (e.g. missing columns before schema_align is applied).
    if (upsertErr) console.error("subscriptions upsert failed:", upsertErr.code, upsertErr.message);

    // Link to the Supabase user when checkout carried a verified user id (see /api/checkout).
    // Separate update so a missing user_id column (migration 20261002060100 not applied yet)
    // can never break the main subscription write.
    const linkedUserId = subscription.metadata?.user_id;
    if (linkedUserId && /^[0-9a-f-]{36}$/i.test(linkedUserId)) {
      const { error: linkErr } = await supabase.from("subscriptions")
        .update({ user_id: linkedUserId })
        .eq("stripe_subscription_id", subscription.id);
      if (linkErr && linkErr.code !== "42703") console.warn("subscriptions user_id link:", linkErr.message);
    }
  };

  try {
    switch (event.type) {
      case "customer.subscription.created":
      case "customer.subscription.updated": {
        const subscription = event.data.object as Stripe.Subscription;
        await syncSubscription(subscription, event.type === "customer.subscription.created");
        break;
      }
      case "checkout.session.completed":
      case "checkout.session.async_payment_succeeded": {
        // Fulfillment for the pay-now path (and no-card trials). Status comes from the Subscription, not the success page.
        const session = event.data.object as Stripe.Checkout.Session;
        if (session.mode !== "subscription" || !session.subscription) break;
        if (session.payment_status !== "paid" && session.payment_status !== "no_payment_required") break;
        const subId = typeof session.subscription === "string" ? session.subscription : session.subscription.id;
        const subscription = await stripe.subscriptions.retrieve(subId);
        const priceId = process.env.STRIPE_PRICE_ID;
        const ours = subscription.metadata?.product === "stackedwork" || (priceId && subscription.items.data.some((i) => i.price?.id === priceId));
        if (!ours) break;
        if (subscription.status !== "active" && subscription.status !== "trialing") break;
        const { data: prior } = await supabase.from("subscriptions").select("stripe_subscription_id").eq("stripe_subscription_id", subscription.id).maybeSingle();
        await syncSubscription(subscription, !prior && subscription.metadata?.offer === "founding");
        break;
      }
      case "customer.subscription.deleted": {
        const subscription = event.data.object;
        await supabase.from("subscriptions").update({
          status: "cancelled",
          cancelled_at: new Date().toISOString(),
          updated_at: new Date().toISOString(),
        }).eq("stripe_subscription_id", subscription.id);
        break;
      }
      case "invoice.payment_failed": {
        const invoice = event.data.object;
        await supabase.from("subscriptions").update({
          status: "past_due",
          updated_at: new Date().toISOString(),
        }).eq("stripe_customer_id", invoice.customer);
        await notifyOwner(
          `⚠️ Payment failed — ${invoice.customer_email}`,
          `<div style="font-family:sans-serif;max-width:500px">
            <h2 style="color:#c0392b">Payment Failed</h2>
            <p><strong>Customer:</strong> ${invoice.customer_email}</p>
            <p><strong>Amount:</strong> $${((invoice.amount_due ?? 0) / 100).toFixed(2)}</p>
            <p style="margin-top:24px;color:#666">Their account has been marked past due. Stripe will retry automatically.</p>
          </div>`
        );
        break;
      }
      case "invoice.payment_succeeded": {
        const invoice = event.data.object as Stripe.Invoice;
        // Renewals, and a pay-now first invoice (amount_paid > 0). A $0 trial invoice must not flip status to active.
        const firstCharge = invoice.billing_reason === "subscription_create" && (invoice.amount_paid ?? 0) > 0;
        if (invoice.billing_reason === "subscription_cycle" || firstCharge) {
          const subRef = invoice.subscription;
          const subId = typeof subRef === "string" ? subRef : subRef?.id;
          // This invoice's subscription only. A customer-wide update would mark an older canceled row active again.
          if (subId) {
            await supabase.from("subscriptions").update({
              status: "active",
              updated_at: new Date().toISOString(),
            }).eq("stripe_subscription_id", subId);
          }
        }
        break;
      }
    }
    return NextResponse.json({ received: true });
  } catch (error) {
    console.error("Webhook error:", error);
    return NextResponse.json({ error: "Webhook failed" }, { status: 500 });
  }
}
