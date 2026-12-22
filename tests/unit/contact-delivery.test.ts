import assert from "node:assert/strict";
import { test } from "node:test";
import { Firestore } from "firebase-admin/firestore";
import { POST } from "../../app/api/leads/route";

assert.match(process.env.FIRESTORE_EMULATOR_HOST || "", /^127\.0\.0\.1:\d+$/);
const projectId = "demo-ironclad-booking-notifications";
process.env.NEXT_PUBLIC_FIREBASE_PROJECT_ID = projectId;
process.env.CONDUIT_FORM_SECRET = "producer-test";
process.env.LEAD_WEBHOOK_URL = "https://api.example.test/submit";
const db = new Firestore({ projectId });
const submit = (service: string) => POST(new Request("http://localhost/api/leads", {
  method: "POST",
  body: JSON.stringify({ name: "Test Contact", phone: "5125550100", service, message: "Check drain",
    entry_timestamp: new Date().toISOString(), page_url: "https://example.test/contact" }),
}));

test("contact and booking use the same server-only authentication", async (t) => {
  let headers = new Headers();
  t.mock.method(globalThis, "fetch", async (_url: string, init: RequestInit) => {
    headers = new Headers(init.headers);
    return new Response("{}", { status: 200 });
  });
  const response = await submit("accepted");
  assert.equal(response.status, 201);
  assert.equal(headers.get("X-Form-Secret"), "producer-test");
  assert.doesNotMatch(await response.text(), /producer-test/);
  assert.equal((await submit("accepted")).status, 429);
});

test("refused lead queues one mail per address before acknowledging concurrent visitors", async (t) => {
  t.mock.method(globalThis, "fetch", async () => new Response("", { status: 403 }));
  const recipient = `office-${Date.now()}@example.test`;
  process.env.BOOKING_NOTIFY_EMAILS = `${recipient}, ${recipient.toUpperCase()}`;
  const responses = await Promise.all([submit("fallback"), submit("fallback")]);
  assert.deepEqual(responses.map(r => r.status), [201, 201]);
  const mail = await db.collection("mail").where("to", "==", recipient).get();
  assert.equal(mail.size, 1);
  const data = mail.docs[0].data();
  assert.match(data.message.text, /Test Contact/);
  assert.match(data.message.text, /5125550100/);
  assert.match(data.message.text, /Check drain/);
  assert.equal((await submit("fallback")).status, 429);
});

test("double failure allows an immediate retry", async (t) => {
  process.env.BOOKING_NOTIFY_EMAILS = "";
  let status = 503;
  t.mock.method(globalThis, "fetch", async () => new Response("", { status }));
  assert.equal((await submit("retry")).status, 502);
  status = 200;
  assert.equal((await submit("retry")).status, 201);
});
