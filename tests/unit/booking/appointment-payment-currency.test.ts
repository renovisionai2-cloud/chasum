import { beforeEach, describe, expect, it, vi } from "vitest";
import { createAppointment } from "@/lib/actions/appointments";

const mocks = vi.hoisted(() => ({
  business: vi.fn(), create: vi.fn(), record: vi.fn(), transactions: vi.fn(),
  log: vi.fn(), notify: vi.fn(), revalidate: vi.fn(),
}));
vi.mock("@/lib/actions/business", () => ({ getOrCreateBusiness: mocks.business }));
vi.mock("@/lib/booking-engine", () => ({ createBooking: mocks.create }));
vi.mock("@/lib/commerce", () => ({
  recordCommercePayment: mocks.record,
  listTransactions: mocks.transactions,
  parsePaymentMethod: (method: string) => method,
}));
vi.mock("@/lib/booking-engine/conflicts", () => ({ logAppointmentChange: mocks.log }));
vi.mock("@/lib/notifications/booking-delivery", () => ({ deliverBookingNotifications: mocks.notify }));
vi.mock("next/cache", () => ({ revalidatePath: mocks.revalidate }));
// Financial dashboard reads are separate from the trusted currency writer contract under test.
vi.mock("@/lib/commerce/financial-aggregate", () => ({ readFinancialAggregate: vi.fn(), singleFinancialAmount: vi.fn() }));

function form(clientCurrency?: string) {
  const data = new FormData();
  Object.entries({
    customer_id: "customer", service_id: "service", staff_id: "staff",
    location_id: "location", start_time: "2026-12-10T15:30:00Z",
    price_cents: "10000", tax_cents: "0", deposit_cents: "2500",
    payment_mode: "custom", payment_amount_cents: "2537", payment_method: "cash",
    payment_idempotency_key: "bs-currency", payment_send_receipt: "0",
  }).forEach(([key, value]) => data.set(key, value));
  if (clientCurrency) {
    data.set("currency", clientCurrency);
    data.set("payment_currency", clientCurrency);
  }
  return data;
}

describe("Reception payment denomination from trusted Business", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mocks.create.mockResolvedValue({ phase: "success", data: { appointmentId: "appt" } });
    mocks.transactions.mockResolvedValue([]);
    mocks.record.mockResolvedValue({ ok: true, transaction: { id: "tx", amountCents: 2537 } });
    mocks.notify.mockResolvedValue({ items: [] });
  });

  it.each([
    ["cad", undefined], ["usd", undefined], ["cad", "usd"], ["usd", "cad"],
  ])("passes trusted %s when client currency is %s", async (currency, clientCurrency) => {
    mocks.business.mockResolvedValue({ id: "business", currency });
    const result = await createAppointment({}, form(clientCurrency));
    expect(result.payment).toMatchObject({ status: "recorded", amountCents: 2537 });
    expect(mocks.create).toHaveBeenCalledOnce();
    expect(mocks.record).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      businessId: "business", customerId: "customer", appointmentId: "appt",
      amountCents: 2537, currency, method: "cash", forceManual: true, sendReceiptEmail: false,
    }));
  });
});
