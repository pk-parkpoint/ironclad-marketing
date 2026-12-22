import { notificationDatabase } from "@/lib/booking-email";
import { BOOKING_BUSINESS_KEY } from "@/lib/booking-lead";
import type { LeadRouteBucket, LeadSubmission } from "@/lib/leads";

export async function queueContactEmail(lead: LeadSubmission, route: LeadRouteBucket) {
  const recipients = new Set((process.env.BOOKING_NOTIFY_EMAILS ?? "").split(",")
    .map(address => address.trim().toLowerCase()).filter(Boolean));
  if (!recipients.size) throw new Error("No contact notification recipients configured");
  const message = {
    subject: `Ironclad website contact (${route})`,
    text: [
      "Conduit could not confirm receipt. Check Pulse before following up.",
      `Name: ${lead.name}`, `Phone: ${lead.phone}`, `Email: ${lead.email ?? ""}`,
      `Business: ${lead.business_name ?? ""}`, `Service: ${lead.service}`,
      `Address: ${lead.site_address || lead.address || ""}`,
      `Service area: ${lead.service_area ?? ""}`, `Page: ${lead.page_url}`,
      `Message: ${lead.message ?? ""}`,
    ].join("\n"),
  };
  const db = notificationDatabase();
  const batch = db.batch();
  for (const to of recipients) {
    batch.create(db.collection("mail").doc(), {
      to, business_id: BOOKING_BUSINESS_KEY, message,
      from: '"Ironclad Contact" <noreply@mainconduit.com>',
    });
  }
  await batch.commit();
}
