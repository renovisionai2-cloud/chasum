import { commerceDiagnosticMessage } from "@/lib/commerce/diagnostics";
import { writeCommerceAudit } from "@/lib/commerce/audit";
import { mapInvoice, mapInvoiceLine } from "@/lib/commerce/mappers";
import { formatMoneyCents } from "@/lib/commerce/money";
import type { CommerceInvoice } from "@/lib/commerce/types";
import { logQueryError, isSoftSchemaFallbackAllowed } from "@/lib/supabase/errors";
import { createClient } from "@/lib/supabase/server";
import { addDays, format } from "date-fns";

async function nextInvoiceNumber(businessId: string): Promise<string | null> {
  const supabase = await createClient();
  const { data: existing, error: readError } = await supabase
    .from("commerce_invoice_sequences")
    .select("next_number, prefix")
    .eq("business_id", businessId)
    .maybeSingle();

  if (readError) {
    logQueryError("commerce.invoice.seq.read", commerceDiagnosticMessage(readError));
    return null;
  }

  if (!existing) {
    const { error } = await supabase.from("commerce_invoice_sequences").insert({
      business_id: businessId,
      next_number: 2,
      prefix: "INV",
    });
    if (error) {
      logQueryError("commerce.invoice.seq", commerceDiagnosticMessage(error));
      return null;
    }
    return "INV-0001";
  }

  const n = Number(existing.next_number ?? 1);
  const prefix = String(existing.prefix ?? "INV");
  const { data: updated, error: updateError } = await supabase
    .from("commerce_invoice_sequences")
    .update({ next_number: n + 1, updated_at: new Date().toISOString() })
    .eq("business_id", businessId)
    .eq("next_number", n)
    .select("next_number")
    .maybeSingle();
  if (updateError || !updated) {
    logQueryError("commerce.invoice.seq.update", commerceDiagnosticMessage(updateError ?? "Invoice sequence update affected no row."));
    return null;
  }

  return `${prefix}-${String(n).padStart(4, "0")}`;
}

export async function createInvoiceForAppointment(input: {
  businessId: string;
  appointmentId: string;
  actorId?: string | null;
  dueInDays?: number;
}): Promise<{ invoice: CommerceInvoice | null; error?: string; existingInvoiceUnverified?: boolean }> {
  const supabase = await createClient();

  const apptSelectFull =
    "id, business_id, customer_id, service_id, price_cents, tax_cents, discount_cents, deposit_cents, invoice_number, payment_status, amount_paid_cents, services(name, price)";

  const { data: appt, error: apptErr } = await supabase
    .from("appointments")
    .select(apptSelectFull)
    .eq("id", input.appointmentId)
    .eq("business_id", input.businessId)
    .maybeSingle();

  if (apptErr) logQueryError("commerce.invoice.appointment.read", commerceDiagnosticMessage(apptErr));

  if (
    apptErr &&
    (apptErr.message.includes("payment_status") ||
      apptErr.message.includes("price_cents") ||
      apptErr.message.includes("amount_paid") ||
      apptErr.message.includes("tax_cents") ||
      apptErr.message.includes("discount_cents"))
  ) {
    return {
      invoice: null,
      error: "Appointment payment totals are unavailable. Invoice creation requires verified payment totals.",
    };
  }

  if (apptErr || !appt) {
    return {
      invoice: null,
      error: apptErr?.message?.includes("payment_status")
        ? "Couldn't load this appointment for invoicing. Payments may not be fully set up yet."
        : (apptErr?.message ?? "Appointment not found."),
    };
  }

  // Never replace or bind an existing invoice whose identity/lines cannot be
  // verified. Payment collection may continue independently of that invoice.
  try {
    const { data: existing, error: existingError } = await supabase
      .from("commerce_invoices")
      .select("*")
      .eq("appointment_id", input.appointmentId)
      .eq("business_id", input.businessId)
      .maybeSingle();

    if (existingError) throw new Error(existingError.message);
    if (existing) {
      const invoice = await getInvoiceById(input.businessId, String(existing.id));
      if (!invoice?.lines.length) throw new Error("Existing invoice or its lines could not be verified.");
      return { invoice };
    }
  } catch (error) {
    logQueryError("commerce.invoice.existing.verify", commerceDiagnosticMessage(error));
    return {
      invoice: null,
      existingInvoiceUnverified: true,
      error: "Existing invoice needs review. It could not be verified for payment binding.",
    };
  }

  const service = appt.services as
    | { name?: string; price?: number }
    | { name?: string; price?: number }[]
    | null;
  const serviceRow = Array.isArray(service) ? service[0] : service;

  const [{ data: customerRow }, { data: businessRow }] = await Promise.all([
    supabase
      .from("customers")
      .select("id, name, email, phone")
      .eq("id", appt.customer_id)
      .maybeSingle(),
    supabase
      .from("businesses")
      .select("name, email, phone, currency")
      .eq("id", input.businessId)
      .maybeSingle(),
  ]);

  // Stored appointment price_cents is the tax-exclusive subtotal; tax_cents is
  // separate. Explicit 0 is a valid stored amount and must not fall back to the
  // current catalog price. Catalog fallback is only for null/absent price.
  const catalogPriceCents = Math.round(Number(serviceRow?.price ?? 0) * 100);
  const storedPriceRaw = (appt as { price_cents?: unknown }).price_cents;
  const priceCents =
    storedPriceRaw == null
      ? catalogPriceCents
      : Math.max(0, Math.round(Number(storedPriceRaw)));
  const taxCents = Math.max(0, Math.round(Number(appt.tax_cents ?? 0)));
  const discountCents = Number(appt.discount_cents ?? 0);
  const subtotal = priceCents;
  const lineUnit = priceCents;
  const total = Math.max(0, priceCents + taxCents);
  const amountPaid = Number(appt.amount_paid_cents ?? 0);
  const balance = Math.max(0, total - amountPaid);

  const invoiceNumber =
    (appt.invoice_number as string | null) ||
    (await nextInvoiceNumber(input.businessId));

  if (!invoiceNumber) {
    return {
      invoice: null,
      error:
        "Could not allocate an invoice number. Review invoice sequencing before continuing.",
    };
  }

  const status =
    balance <= 0 ? "paid" : amountPaid > 0 ? "partial" : ("open" as const);
  const issueDate = format(new Date(), "yyyy-MM-dd");
  const dueDate = format(
    addDays(new Date(), input.dueInDays ?? 7),
    "yyyy-MM-dd",
  );

  const { data: inv, error: invErr } = await supabase
    .from("commerce_invoices")
    .insert({
      business_id: input.businessId,
      customer_id: appt.customer_id,
      appointment_id: input.appointmentId,
      invoice_number: invoiceNumber,
      currency: businessRow?.currency ?? "usd",
      status,
      issue_date: issueDate,
      due_date: dueDate,
      subtotal_cents: subtotal,
      tax_cents: taxCents,
      discount_cents: discountCents,
      total_cents: total,
      amount_paid_cents: amountPaid,
      balance_cents: balance,
      paid_at: balance <= 0 ? new Date().toISOString() : null,
      business_snapshot: {
        name: businessRow?.name ?? null,
        email: businessRow?.email ?? null,
        phone: businessRow?.phone ?? null,
      },
      customer_snapshot: {
        name: customerRow?.name ?? null,
        email: customerRow?.email ?? null,
        phone: customerRow?.phone ?? null,
      },
    })
    .select("*")
    .single();

  if (invErr || !inv) {
    if (invErr && isSoftSchemaFallbackAllowed(invErr.message)) {
      return {
        invoice: null,
        error:
          "Payments aren't fully set up yet. Contact support to finish commerce setup.",
      };
    }
    return { invoice: null, error: invErr?.message ?? "Could not create invoice." };
  }

  const { error: lineError } = await supabase.from("commerce_invoice_lines").insert({
    business_id: input.businessId,
    invoice_id: inv.id,
    sort_order: 0,
    description: serviceRow?.name ?? "Service",
    quantity: 1,
    unit_amount_cents: lineUnit,
    tax_cents: taxCents,
    discount_cents: discountCents,
    total_cents: total,
    service_id: appt.service_id,
  });

  if (lineError) {
    logQueryError("commerce.invoice.lines.create", commerceDiagnosticMessage(lineError));
    return { invoice: null, error: "Invoice created, but its lines could not be saved. Review the invoice before continuing." };
  }

  if (!appt.invoice_number) {
    const { data: updated, error: updateError } = await supabase
      .from("appointments")
      .update({ invoice_number: invoiceNumber })
      .eq("id", input.appointmentId)
      .eq("business_id", input.businessId)
      .select("id")
      .maybeSingle();
    if (updateError || !updated) {
      logQueryError("commerce.invoice.appointment.update", commerceDiagnosticMessage(updateError ?? "Invoice appointment sync affected no row."));
      return { invoice: null, error: "Invoice created, but appointment invoice sync failed." };
    }
  }

  await writeCommerceAudit({
    businessId: input.businessId,
    actorId: input.actorId,
    action: "invoice.created",
    entityType: "commerce_invoice",
    entityId: String(inv.id),
    summary: `Invoice ${invoiceNumber} created for appointment`,
    afterState: { invoice_number: invoiceNumber, total_cents: total },
  });

  const invoice = await getInvoiceById(input.businessId, String(inv.id));

  const { createCommerceEvent, emitCommerceEvent } = await import(
    "@/lib/commerce/events"
  );
  await emitCommerceEvent(
    createCommerceEvent({
      type: "invoice.generated",
      businessId: input.businessId,
      customerId: String(appt.customer_id),
      appointmentId: input.appointmentId,
      entityId: String(inv.id),
      payload: {
        invoice_number: invoiceNumber,
        total_cents: total,
      },
    }),
  );

  return { invoice };
}

export async function getInvoiceById(
  businessId: string,
  invoiceId: string,
): Promise<CommerceInvoice | null> {
  const supabase = await createClient();
  const { data, error } = await supabase
    .from("commerce_invoices")
    .select("*")
    .eq("id", invoiceId)
    .eq("business_id", businessId)
    .maybeSingle();

  if (error) {
    logQueryError("commerce.invoice.get", commerceDiagnosticMessage(error));
    return null;
  }
  if (!data) return null;

  const { data: lines, error: linesError } = await supabase
    .from("commerce_invoice_lines")
    .select("*")
    .eq("invoice_id", invoiceId)
    .eq("business_id", businessId)
    .order("sort_order");
  if (linesError) {
    logQueryError("commerce.invoice.lines.get", commerceDiagnosticMessage(linesError));
    return null;
  }

  return mapInvoice(
    data as Record<string, unknown>,
    (lines ?? []).map((l) => mapInvoiceLine(l as Record<string, unknown>)),
  );
}

export async function listInvoices(input: {
  businessId: string;
  customerId?: string;
  status?: string;
  limit?: number;
}): Promise<CommerceInvoice[]> {
  const supabase = await createClient();
  let q = supabase
    .from("commerce_invoices")
    .select("*")
    .eq("business_id", input.businessId)
    .order("issue_date", { ascending: false })
    .limit(input.limit ?? 50);

  if (input.customerId) q = q.eq("customer_id", input.customerId);
  if (input.status) q = q.eq("status", input.status);

  const { data, error } = await q;
  if (error) {
    if (!isSoftSchemaFallbackAllowed(error.message)) {
      logQueryError("commerce.invoice.list", error.message);
    }
    return [];
  }

  return (data ?? []).map((row) =>
    mapInvoice(row as Record<string, unknown>, []),
  );
}

export function formatInvoiceText(invoice: CommerceInvoice): string {
  const biz = invoice.businessSnapshot as {
    name?: string | null;
    email?: string | null;
    phone?: string | null;
  };
  const cust = invoice.customerSnapshot as {
    name?: string | null;
    email?: string | null;
    phone?: string | null;
  };
  const currency = invoice.currency;
  const money = (cents: number) => formatMoneyCents(cents, currency);
  const statusLabels: Record<string, string> = {
    open: "Open",
    partial: "Partially paid",
    paid: "Paid",
    overdue: "Overdue",
    void: "Void",
    draft: "Draft",
  };
  const lines = [
    `Invoice ${invoice.invoiceNumber}`,
    `Status: ${statusLabels[invoice.status] ?? invoice.status}`,
    `Issued: ${invoice.issueDate}`,
    invoice.dueDate ? `Due: ${invoice.dueDate}` : null,
    "",
    `From: ${biz.name ?? "Business"}`,
    biz.email ? `Email: ${biz.email}` : null,
    biz.phone ? `Phone: ${biz.phone}` : null,
    "",
    `Bill to: ${cust.name ?? "Customer"}`,
    cust.email ? `Email: ${cust.email}` : null,
    cust.phone ? `Phone: ${cust.phone}` : null,
    "",
    "Services",
    ...invoice.lines.map(
      (l) => `  ${l.description} × ${l.quantity} — ${money(l.totalCents)}`,
    ),
    "",
    `Subtotal: ${money(invoice.subtotalCents)}`,
    `Tax: ${money(invoice.taxCents)}`,
    `Discount: ${money(invoice.discountCents)}`,
    `Total: ${money(invoice.totalCents)}`,
    `Paid: ${money(invoice.amountPaidCents)}`,
    `Balance due: ${money(invoice.balanceCents)}`,
    "",
    `Thank you for visiting ${biz.name ?? "us"}. We look forward to seeing you again.`,
  ].filter(Boolean);

  return lines.join("\n");
}
