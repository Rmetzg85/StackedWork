import { cookies } from "next/headers";
import type { Metadata } from "next";
import LoginView from "./LoginClient";
import { TRIAL_DAYS, LIST_PRICE, isFoundingPlan } from "../lib/offer";
import { LANG_COOKIE } from "../lib/es-lang";

// Server wrapper: picks the variant from the URL so /login?mode=signin renders "Welcome back" in the first paint
// (no signup→signin flash) and ?email= is pre-filled. ?plan=founding is the pay-now signup (no trial).
// The sw_lang session cookie (set by the homepage Spanish welcome) or ?lang=es renders the form in Spanish.
// Everything interactive lives in LoginClient.tsx.
export async function generateMetadata({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }): Promise<Metadata> {
  const q = await searchParams;
  const founding = isFoundingPlan(q.plan);
  return {
    title: founding ? `Start today at ${LIST_PRICE}/mo` : "Start Your Free Trial or Sign In",
    description: founding
      ? `Create your StackedWork account and start today at ${LIST_PRICE}/mo. Monthly, cancel anytime. Charged today. Or start the ${TRIAL_DAYS}-day free trial with no card.`
      : `Create your StackedWork account with an email and a password: ${TRIAL_DAYS} days free, no credit card, then ${LIST_PRICE}/mo if you add a card.`,
    alternates: { canonical: "https://www.letstaystacked.com/login" },
  };
}

export default async function LoginPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const q = await searchParams;
  const initialMode = q.mode === "signin" ? "signin" : "signup";
  const initialEmail = typeof q.email === "string" ? q.email.slice(0, 254) : "";
  const initialPlan = isFoundingPlan(q.plan) ? "founding" : "trial";
  const stored = (await cookies()).get(LANG_COOKIE)?.value;
  const initialLang = q.lang === "es" || (q.lang !== "en" && stored === "es") ? "es" : "en";
  return <LoginView initialMode={initialMode} initialEmail={initialEmail} initialPlan={initialPlan} initialLang={initialLang} />;
}
