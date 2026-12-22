import { NextResponse } from "next/server";
import {
  deliverLeadOnce,
  checkLeadRateLimit,
  classifyLeadRoute,
  evaluateSpamScore,
  validateLeadPayload,
} from "@/lib/leads";

import { conduitWebhookHeaders } from "@/lib/conduit-webhook-headers";
import { queueContactEmail } from "@/lib/contact-email";

const WEBHOOK_TIMEOUT_MS = 8 * 1000;
const SPAM_BLOCK_THRESHOLD = 25;

function getClientIp(request: Request): string {
  const forwarded = request.headers.get("x-forwarded-for");
  if (forwarded) {
    return forwarded.split(",")[0].trim();
  }
  return request.headers.get("x-real-ip")?.trim() || "unknown";
}

async function postLeadWebhook(payload: unknown) {
  const webhookUrl = process.env.LEAD_WEBHOOK_URL?.trim();
  if (!webhookUrl || webhookUrl.includes("example.com")) {
    throw new Error("lead_webhook_missing");
  }

  const abortController = new AbortController();
  const timeout = setTimeout(() => abortController.abort(), WEBHOOK_TIMEOUT_MS);
  try {
    const response = await fetch(webhookUrl, {
      method: "POST",
      headers: conduitWebhookHeaders(),
      redirect: "error",
      body: JSON.stringify(payload),
      signal: abortController.signal,
    });
    if (!response.ok) {
      throw new Error(`lead_webhook_failed:${response.status}`);
    }
    return "sent" as const;
  } finally {
    clearTimeout(timeout);
  }
}

export async function POST(request: Request) {
  const payload = await request.json().catch(() => null);
  const validation = validateLeadPayload(payload);
  if (!validation.valid) {
    return NextResponse.json({ error: "validation_failed", details: validation.errors }, { status: 400 });
  }

  const ip = getClientIp(request);
  const now = Date.now();
  if (!checkLeadRateLimit({ ip, now })) {
    return NextResponse.json({ error: "rate_limited" }, { status: 429 });
  }

  const submission = validation.data;
  const spamScore = evaluateSpamScore(submission);
  if (spamScore >= SPAM_BLOCK_THRESHOLD) {
    return NextResponse.json({ error: "spam_rejected", spamScore }, { status: 400 });
  }

  const routeBucket = classifyLeadRoute(submission);
  const leadRecord = {
    ...submission,
    received_at: new Date(now).toISOString(),
    route_bucket: routeBucket,
    spam_score: spamScore,
    ip,
  };

  try {
    const delivery = await deliverLeadOnce(submission, now, async () => {
      try {
        return await postLeadWebhook({ eventType: "lead_submitted", lead: leadRecord });
      } catch {
        console.warn("[contact] webhook unavailable, queueing office email");
        await queueContactEmail(submission, routeBucket);
        return "email" as const;
      }
    });
    if (delivery === "duplicate") {
      return NextResponse.json({ error: "duplicate_submission" }, { status: 429 });
    }
    return NextResponse.json(
      { status: "accepted", routeBucket, spamScore, webhookStatus: delivery },
      { status: 201 },
    );
  } catch {
    console.error("[contact] webhook and office email queue failed");
    return NextResponse.json({ error: "lead_delivery_failed" }, { status: 502 });
  }
}
