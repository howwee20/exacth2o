import { serve } from "https://deno.land/std@0.224.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.45.4";
import { enforcePublicSubmission } from "../_shared/abuse-prevention.mjs";
import { publicIntakeProjectId } from "../_shared/installation-config.mjs";

type QuotePayload = {
  action?: string;
  requestId?: string;
  name?: string;
  email?: string;
  phone?: string;
  organization?: string;
  application?: string;
  timeline?: string;
  message?: string;
  sourceUrl?: string;
  honey?: string;
};

const allowedOrigins = new Set([
  "https://exacth2o.com",
  "https://www.exacth2o.com",
  "http://exacth2o.com",
  "http://www.exacth2o.com",
  "https://howwee20.github.io",
  "http://127.0.0.1:8123",
  "http://localhost:8123",
]);

function corsHeaders(origin: string | null) {
  const allowedOrigin = origin && allowedOrigins.has(origin) ? origin : "https://exacth2o.com";
  return {
    "Access-Control-Allow-Origin": allowedOrigin,
    "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Vary": "Origin",
  };
}

function jsonResponse(body: unknown, status: number, origin: string | null) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      ...corsHeaders(origin),
      "Content-Type": "application/json; charset=utf-8",
    },
  });
}

function clean(value: unknown, maxLength: number) {
  if (typeof value !== "string") return "";
  return value.trim().replace(/\s+/g, " ").slice(0, maxLength);
}

function cleanMessage(value: unknown) {
  if (typeof value !== "string") return "";
  return value.trim().slice(0, 3000);
}

function isEmail(value: string) {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value);
}

function escapeHtml(value: string) {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#039;");
}

function field(label: string, value: string) {
  return `<tr><td style="padding:8px 12px;color:#5f6b62;border-bottom:1px solid #e7ebe5;">${escapeHtml(label)}</td><td style="padding:8px 12px;border-bottom:1px solid #e7ebe5;">${escapeHtml(value || "Not provided")}</td></tr>`;
}

function buildEmailHtml(submission: Submission) {
  return `
    <div style="font-family:Arial,sans-serif;color:#0e1a14;line-height:1.5;">
      <h1 style="margin:0 0 12px;font-size:22px;">New ExactH2O quote request</h1>
      <p style="margin:0 0 18px;color:#5f6b62;">A visitor submitted the quote form on exacth2o.com.</p>
      <table style="border-collapse:collapse;width:100%;max-width:680px;border:1px solid #e7ebe5;">
        ${field("Name", submission.name)}
        ${field("Email", submission.email)}
        ${field("Phone", submission.phone)}
        ${field("Organization", submission.organization)}
        ${field("Application", submission.application)}
        ${field("Timeline", submission.timeline)}
        ${field("Source page", submission.sourceUrl)}
      </table>
      <h2 style="margin:22px 0 8px;font-size:16px;">Project details</h2>
      <div style="white-space:pre-wrap;padding:14px 16px;background:#f4f1eb;border:1px solid #e7ebe5;">${escapeHtml(submission.message)}</div>
    </div>
  `;
}

function buildEmailText(submission: Submission) {
  return [
    "New ExactH2O quote request",
    "",
    `Name: ${submission.name}`,
    `Email: ${submission.email}`,
    `Phone: ${submission.phone || "Not provided"}`,
    `Organization: ${submission.organization || "Not provided"}`,
    `Application: ${submission.application}`,
    `Timeline: ${submission.timeline || "Not provided"}`,
    `Source page: ${submission.sourceUrl || "Not provided"}`,
    "",
    "Project details:",
    submission.message,
  ].join("\n");
}

type Submission = Required<Pick<QuotePayload, "name" | "email" | "phone" | "organization" | "application" | "timeline" | "message" | "sourceUrl">>;

function salesClient(url: string, key: string) {
  return createClient(url, key, { auth: { persistSession: false } });
}

// Support still uses QUOTE_EMAIL_TO. Never fall back to that mailbox for sales.
function quoteRecipients(): string[] {
  const addresses = (Deno.env.get("QUOTE_NOTIFY_EMAILS") ?? "")
    .split(",").map((address) => address.trim().toLowerCase()).filter(Boolean);
  if (!addresses.every(isEmail)) return [];
  return [...new Set(addresses)];
}

async function deliverQuote(supabase: ReturnType<typeof salesClient>, quote: { id: string }, submission: Submission, emailTo: string[], origin: string | null) {
  const resendApiKey = Deno.env.get("NOTIFICATION_RESEND_API_KEY") || Deno.env.get("RESEND_API_KEY");
  const emailFrom = Deno.env.get("NOTIFICATION_FROM_EMAIL") || Deno.env.get("QUOTE_EMAIL_FROM");

  if (!emailTo.length || !resendApiKey || !emailFrom) {
    await supabase
      .from("quote_requests")
      .update({
        notification_email: emailTo.join(", "),
        notification_status: "failed",
        notification_error: !emailTo.length
          ? "Quote notification recipients are missing or invalid"
          : "Email sender or provider key is missing",
      })
      .eq("id", quote.id);

    return jsonResponse({
      ok: true,
      warning: "Quote was saved, but email notifications are not configured yet.",
      requestId: quote.id,
    }, 200, origin);
  }

  const emailResponse = await fetch("https://api.resend.com/emails", {
    method: "POST",
    signal: AbortSignal.timeout(10000),
    headers: {
      "Authorization": `Bearer ${resendApiKey}`,
      "Idempotency-Key": `exacth2o-quote-${quote.id}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      from: emailFrom,
      to: emailTo,
      reply_to: submission.email,
      subject: `New ExactH2O quote request from ${submission.name}`,
      text: buildEmailText(submission),
      html: buildEmailHtml(submission),
    }),
  }).catch(() => null);

  const emailResult = await emailResponse?.json().catch(() => ({}));

  if (!emailResponse?.ok) {
    await supabase
      .from("quote_requests")
      .update({
        notification_email: emailTo.join(", "),
        notification_status: "failed",
        notification_error: typeof emailResult?.message === "string"
          ? emailResult.message
          : emailResponse ? `Resend returned ${emailResponse.status}` : "Email provider was unreachable",
      })
      .eq("id", quote.id);

    return jsonResponse({
      ok: true,
      warning: "Quote was saved, but the email notification failed.",
      requestId: quote.id,
    }, 200, origin);
  }

  const { error: recordError } = await supabase
    .from("quote_requests")
    .update({
      notification_email: emailTo.join(", "),
      notification_status: "sent",
      notification_error: null,
      resend_id: typeof emailResult?.id === "string" ? emailResult.id : null,
    })
    .eq("id", quote.id);

  if (recordError) return jsonResponse({ ok: true, warning: "Email accepted. Delivery status could not be saved.", requestId: quote.id }, 200, origin);
  return jsonResponse({ ok: true, requestId: quote.id }, 200, origin);
}

serve(async (request) => {
  const origin = request.headers.get("Origin");
  const intakeProjectId = publicIntakeProjectId(Deno.env.toObject());

  if (request.method === "OPTIONS") {
    return new Response(null, { status: 204, headers: corsHeaders(origin) });
  }

  if (request.method !== "POST") {
    return jsonResponse({ error: "Method not allowed" }, 405, origin);
  }
  if (!intakeProjectId) {
    return jsonResponse({ error: "Public intake is not configured" }, 503, origin);
  }

  if (origin && !allowedOrigins.has(origin)) {
    return jsonResponse({ error: "Origin not allowed" }, 403, origin);
  }

  let payload: QuotePayload;
  try {
    payload = await request.json();
  } catch {
    return jsonResponse({ error: "Invalid request body" }, 400, origin);
  }

  if (!payload || typeof payload !== "object") return jsonResponse({ error: "Invalid request body" }, 400, origin);
  const emailTo = quoteRecipients();
  if (payload.action === "retry_sales_email") {
    const authorization = request.headers.get("Authorization");
    const url = Deno.env.get("SUPABASE_URL");
    const anonKey = Deno.env.get("SUPABASE_ANON_KEY");
    const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
    if (!authorization) return jsonResponse({error:"Sign in to retry a sales email."}, 401, origin);
    if (!url || !anonKey || !serviceKey) return jsonResponse({error:"Sales email is unavailable."}, 503, origin);
    if (typeof payload.requestId !== "string" || !/^[0-9a-f-]{36}$/i.test(payload.requestId)) return jsonResponse({error:"Invalid request ID."},400,origin);
    const viewer = createClient(url, anonKey, {global:{headers:{Authorization:authorization}},auth:{persistSession:false}});
    const allowed = await viewer.rpc("is_sales_support_staff", {check_project_id:intakeProjectId});
    if (allowed.error || allowed.data !== true) return jsonResponse({error:"Sales inbox access is required."},403,origin);
    const {data: lead, error} = await viewer.from("quote_requests")
      .select("id,name,email,phone,organization,application,timeline,message,source_url,notification_status")
      .eq("project_id",intakeProjectId).eq("id",payload.requestId).maybeSingle();
    if (error || !lead) return jsonResponse({error:"Quote unavailable."},404,origin);
    if (lead.notification_status !== "failed") return jsonResponse({error:"Only a failed sales email can be retried."},409,origin);
    const stored = {name:lead.name, email:lead.email, phone:lead.phone ?? "", organization:lead.organization ?? "", application:lead.application,
      timeline:lead.timeline ?? "", message:lead.message ?? "", sourceUrl:lead.source_url ?? ""};
    return deliverQuote(salesClient(url,serviceKey), {id:lead.id}, stored, emailTo, origin);
  }

  if (payload.honey) {
    return jsonResponse({ ok: true }, 200, origin);
  }

  const submission = {
    name: clean(payload.name, 120),
    email: clean(payload.email, 200).toLowerCase(),
    phone: clean(payload.phone, 40),
    organization: clean(payload.organization, 160),
    application: clean(payload.application, 120),
    timeline: clean(payload.timeline, 120),
    message: cleanMessage(payload.message),
    sourceUrl: clean(payload.sourceUrl, 500),
  };

  if (!submission.name || !isEmail(submission.email) || !submission.application || !submission.message) {
    return jsonResponse({ error: "Missing required fields" }, 400, origin);
  }

  const supabaseUrl = Deno.env.get("SUPABASE_URL");
  const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  const rateLimitSalt = Deno.env.get("PUBLIC_FORM_RATE_LIMIT_SALT")?.trim();
  if (!supabaseUrl || !serviceRoleKey || !rateLimitSalt) {
    return jsonResponse({ error: "Server is missing Supabase configuration" }, 500, origin);
  }

  const supabase = salesClient(supabaseUrl, serviceRoleKey);

  let submissionFingerprint = "";
  try {
    const guard = await enforcePublicSubmission({
      request,
      admin: supabase,
      scope: "quote",
      payload: submission,
      maxRequests: 5,
      salt: rateLimitSalt,
    });
    submissionFingerprint = guard.fingerprint;
    if (guard.duplicate) return jsonResponse({ ok: true, duplicate: true }, 200, origin);
    if (!guard.allowed) {
      return jsonResponse({ error: "Too many requests. Please try again later." }, 429, origin);
    }
  } catch (error) {
    console.error("Quote submission guard failed", error);
    return jsonResponse({ error: "Could not validate this request" }, 503, origin);
  }

  const { data: savedRows, error: insertError } = await supabase.rpc(
    "save_public_quote_submission",
    {
      submission_data: {
        project_id: intakeProjectId,
        name: submission.name,
        email: submission.email,
        phone: submission.phone,
        organization: submission.organization,
        application: submission.application,
        timeline: submission.timeline,
        message: submission.message,
        source_url: submission.sourceUrl,
        referrer: clean(request.headers.get("Referer"), 500),
        origin: origin ?? "",
        user_agent: clean(request.headers.get("User-Agent"), 500),
      },
      submission_fingerprint_value: submissionFingerprint,
      notification_recipient: emailTo.join(", "),
    },
  );
  const saved = Array.isArray(savedRows) ? savedRows[0] : savedRows;

  if (insertError || !saved?.request_id) {
    return jsonResponse({ error: "Could not save quote request" }, 500, origin);
  }
  if (saved.duplicate === true) return jsonResponse({ ok: true, duplicate: true }, 200, origin);
  const quote = { id: String(saved.request_id) };

  return deliverQuote(supabase, quote, submission, emailTo, origin);
});
