"use client";

import type { LocationScope } from "@/lib/location/constants";
import {
  filterServicesOfferedAtLocation,
  type OperatorServiceCatalogItem,
} from "@/lib/services/operator-catalog";

import { BookingNotificationStatus } from "@/components/booking/booking-notification-status";
import {
  BookingPaymentSection,
  confirmButtonLabel,
  defaultBookingPaymentDraft,
  type BookingPaymentDraft,
} from "@/components/booking/booking-payment-section";
import { BookingSummaryCard } from "@/components/booking/booking-summary-card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { AlertMessage } from "@/components/ui/form-feedback";
import { SlotPicker } from "@/components/scheduling/slot-picker";
import { createAppointment } from "@/lib/actions/appointments";
import { previewBookingSheetAvailability } from "@/lib/actions/booking-sheet";
import { quickCreateCustomer } from "@/lib/actions/customers";
import {
  CONTACT_REQUIRED_MESSAGE,
  contactIdentityKey,
  customerEmailLabel,
  isEligibleCustomerEmail,
  isUsablePhone,
  SHARED_PHONE_WARNING,
} from "@/lib/customers/contact-identity";
import { getDashboardAvailableSlots } from "@/lib/actions/scheduling";
import { getEligibleStaffForBooking } from "@/lib/actions/staff";
import type { TaxRate } from "@/lib/business/types";
import type { BookingDraft } from "@/lib/booking/booking-draft";
import { resolveBookingLocationId } from "@/lib/booking/default-location";
import { resolveBookingFinancials } from "@/lib/commerce/booking-financials";
import { formatMoneyCents } from "@/lib/commerce/money";
import { filterEligibleBookingStaff } from "@/lib/booking/eligible-staff";
import {
  OPTIONAL_STAFF_PERSISTENCE_ENABLED,
  RECEPTION_EMPLOYEE_REQUIRED_MESSAGE,
  isUnassignedStaffSelection,
} from "@/lib/booking/optional-staff";
import { resolveBookingDuration } from "@/lib/booking/resolved-duration";
import { formatPhoneInput } from "@/lib/reception/phone-format";
import { pushRecentCustomer } from "@/lib/reception/recent-customers";
import {
  useBookingPreferences,
  writeBookingPreferences,
} from "@/lib/reception/use-booking-preferences";
import type {
  ActionState,
  BookingNotificationStatusItem,
  Customer,
  Location,
  StaffWithServices,
} from "@/lib/types/booking";
import { useToast } from "@/providers/toast-provider";
import { calendarDateInTimezone } from "@/lib/business/datetime";
import { formatBusinessDate, formatBusinessTime, getBusinessTimezone } from "@/lib/locale";
import { timezoneLabel } from "@/lib/constants/timezones";
import { CheckCircle2, UserRound } from "lucide-react";
import {
  useActionState,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";

type QuickAppointmentProps = {
  customers: Customer[];
  services: OperatorServiceCatalogItem[];
  staff: StaffWithServices[];
  locations: Location[];
  taxRates?: TaxRate[];
  currency?: string | null;
  /** Business fallback; the chosen location owns appointment wall time. */
  timezone?: string | null;
  preselectedCustomerId?: string | null;
  defaultSlotIso?: string | null;
  defaultServiceId?: string | null;
  defaultStaffId?: string | null;
  /** Canonical workspace scope for a new quick booking. */
  scope: LocationScope;
  walkInMode?: boolean;
  focusSignal?: number;
  openCreateSignal?: number;
  onSuccess: () => void;
  /** Fired after a booking is created with the new appointment id. */
  onAppointmentConfirmed?: (appointmentId: string) => void;
  /** Open the created appointment in view/edit mode. */
  onViewAppointment?: (appointmentId: string) => void;
  /** Fired when the user starts a fresh draft after confirmation. */
  onStartNewDraft?: () => void;
  onCustomerCreated?: (customer: Customer) => void;
  onClearCustomer?: () => void;
  /** Emits structured draft whenever booking fields change (for Booking Sheet transfer). */
  onDraftChange?: (draft: BookingDraft) => void;
};

function focusNext(
  e: React.KeyboardEvent<HTMLInputElement | HTMLTextAreaElement>,
  next: HTMLElement | null,
  onLast?: () => void,
) {
  if (e.key !== "Enter") return;
  if (e.currentTarget instanceof HTMLTextAreaElement && !e.metaKey && !e.ctrlKey) {
    return;
  }
  e.preventDefault();
  if (next) next.focus();
  else onLast?.();
}

export function QuickAppointmentForm({
  customers: initialCustomers,
  services,
  staff,
  locations,
  taxRates = [],
  currency = "usd",
  timezone,
  preselectedCustomerId,
  defaultSlotIso,
  defaultServiceId,
  defaultStaffId,
  scope,
  walkInMode = false,
  focusSignal = 0,
  openCreateSignal = 0,
  onSuccess,
  onAppointmentConfirmed,
  onViewAppointment,
  onStartNewDraft,
  onCustomerCreated,
  onClearCustomer,
  onDraftChange,
}: QuickAppointmentProps) {
  const { toast } = useToast();
  const formRef = useRef<HTMLFormElement>(null);
  const customerRef = useRef<HTMLSelectElement>(null);
  const firstNameRef = useRef<HTMLInputElement>(null);
  const lastNameRef = useRef<HTMLInputElement>(null);
  const phoneRef = useRef<HTMLInputElement>(null);
  const emailRef = useRef<HTMLInputElement>(null);
  const notesRef = useRef<HTMLTextAreaElement>(null);
  const serviceRef = useRef<HTMLSelectElement>(null);
  const prefs = useBookingPreferences();
  const lastCreateSignal = useRef(0);
  const [extraCustomers, setExtraCustomers] = useState<Customer[]>([]);
  const customers = useMemo(() => {
    const map = new Map<string, Customer>();
    for (const c of initialCustomers) map.set(c.id, c);
    for (const c of extraCustomers) map.set(c.id, c);
    return [...map.values()].sort((a, b) => a.name.localeCompare(b.name));
  }, [initialCustomers, extraCustomers]);

  const preferredLocation = resolveBookingLocationId({
    locations,
    scope,
    preferenceLocationId: prefs.locationId,
  });

  const preferredStaff = defaultStaffId ?? prefs.staffId ?? "";

  const [customerId, setCustomerId] = useState(
    preselectedCustomerId ?? "",
  );
  const [serviceOverride, setServiceOverride] = useState<string | null>(null);
  const [staffOverride, setStaffOverride] = useState<string | null>(null);
  const [locationOverride, setLocationOverride] = useState<string | null>(
    null,
  );
  const locationId = locationOverride ?? preferredLocation;
  const bookingTimezone = getBusinessTimezone({
    locationTimezone: locations.find((l) => l.id === locationId)?.timezone, timezone,
  });
  const staffId = locationId ? (staffOverride ?? preferredStaff) : "";
  const activeServices = (locationId ? filterServicesOfferedAtLocation(services, locationId) : [])
    .filter((service) => service.is_active);
  const serviceId = [serviceOverride, defaultServiceId, prefs.serviceId]
    .find((id) => activeServices.some((service) => service.id === id))
    ?? activeServices[0]?.id ?? "";
  const [date, setDate] = useState(
    walkInMode || !defaultSlotIso
      ? calendarDateInTimezone(new Date(), bookingTimezone)
      : calendarDateInTimezone(defaultSlotIso, bookingTimezone),
  );
  const [slot, setSlot] = useState<string | null>(
    walkInMode ? null : (defaultSlotIso ?? null),
  );
  const [showCreate, setShowCreate] = useState(false);
  const [createSuccess, setCreateSuccess] = useState(false);
  const [firstName, setFirstName] = useState("");
  const [lastName, setLastName] = useState("");
  const [newEmail, setNewEmail] = useState("");
  const [newPhone, setNewPhone] = useState("");
  const [newNotes, setNewNotes] = useState("");
  const [emailTouched, setEmailTouched] = useState(false);
  const [fieldErrors, setFieldErrors] = useState<{
    firstName?: string;
    email?: string;
  }>({});
  const [phoneWarning, setPhoneWarning] = useState<{
    contactKey: string;
    matches: Array<{ id: string; name: string; email: string | null; phone: string | null }>;
  } | null>(null);
  const [creating, setCreating] = useState(false);
  const [bookingPhase, setBookingPhase] = useState<
    "draft" | "confirming" | "confirmed"
  >("draft");
  const [confirmedAppointmentId, setConfirmedAppointmentId] = useState<
    string | null
  >(null);
  const [paymentDraft, setPaymentDraft] = useState<BookingPaymentDraft>(
    defaultBookingPaymentDraft(),
  );
  const paymentIdempotencyKey = useRef(
    `qb-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
  );
  const [confirmedSummary, setConfirmedSummary] = useState<{
    customerName: string;
    serviceName: string;
    when: string;
    employeeName: string | null;
    durationMinutes: number | null;
    locationName: string | null;
  } | null>(null);
  const [confirmedNotifications, setConfirmedNotifications] = useState<
    BookingNotificationStatusItem[]
  >([]);
  const submitGuardRef = useRef(false);

  const [state, formAction, pending] = useActionState(
    createAppointment,
    {} as ActionState,
  );

  const resolvedCustomerId = preselectedCustomerId || customerId;
  const selectedCustomer = customers.find((c) => c.id === resolvedCustomerId);
  const selectedService = activeServices.find((s) => s.id === serviceId);
  const qaCatalogPriceCents = selectedService
    ? Math.round(Number(selectedService.price) * 100)
    : 0;
  const qaFinancials = resolveBookingFinancials({
    catalogPriceCents: qaCatalogPriceCents,
    serviceTaxRateBps: selectedService?.tax_rate_bps,
    taxRates,
    depositRequiredCents: selectedService?.deposit_cents,
    depositRequired: selectedService?.deposit_required,
    currency,
  });
  const qaDepositCents = qaFinancials.depositRequiredCents;

  useEffect(() => {
    setPaymentDraft(defaultBookingPaymentDraft(qaDepositCents));
  }, [serviceId, qaDepositCents]);

  const [eligibleOverride, setEligibleOverride] = useState<
    StaffWithServices[] | null
  >(null);
  const [staffEligibilityNote, setStaffEligibilityNote] = useState<string | null>(
    null,
  );

  const staffPool = eligibleOverride ?? staff;

  const eligibleStaff = useMemo(
    () =>
      locationId ? filterEligibleBookingStaff(staffPool, {
        serviceId,
        locationId,
      }) : [],
    [staffPool, serviceId, locationId],
  );

  // Refresh complete eligible list from the server whenever service/location changes.
  useEffect(() => {
    if (!serviceId || !locationId) {
      setEligibleOverride(null);
      return;
    }
    let cancelled = false;
    void (async () => {
      try {
        const rows = await getEligibleStaffForBooking({
          serviceId,
          locationId,
        });
        if (cancelled) return;
        const asStaff: StaffWithServices[] = rows.map((row) => {
          const existing = staff.find((s) => s.id === row.id);
          return {
            ...(existing ?? {
              business_id: "",
              email: null,
              title: null,
              biography: null,
              qualifications: null,
              color: "#94a3b8",
              photo_url: null,
              phone: null,
              role: "staff",
              created_at: "",
              updated_at: "",
            }),
            id: row.id,
            name: row.name,
            is_active: row.is_active,
            location_id: row.location_id ?? existing?.location_id ?? "",
            staff_services: row.staff_services.map((ss) => ({
              service_id: ss.service_id,
            })),
          } as unknown as StaffWithServices;
        });
        // Attach multi-location rows for eligibility checks without widening the shared type.
        for (const row of rows) {
          const hit = asStaff.find((s) => s.id === row.id) as StaffWithServices & {
            staff_locations?: Array<{ location_id: string }>;
          };
          if (hit) hit.staff_locations = row.staff_locations;
        }
        setEligibleOverride(asStaff);
      } catch {
        if (!cancelled) setEligibleOverride(null);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [serviceId, locationId, staff]);

  // Clear named employee when they are no longer eligible (after refresh).
  useEffect(() => {
    if (!staffId) {
      setStaffEligibilityNote(null);
      return;
    }
    // Avoid clearing while the server eligible list is still loading.
    if (serviceId && eligibleOverride === null) return;
    if (eligibleStaff.some((m) => m.id === staffId)) {
      setStaffEligibilityNote(null);
      return;
    }
    setStaffOverride("");
    setSlot(null);
    setStaffEligibilityNote(
      "The previously selected employee is not available for this service or location. Selection reset to Unassigned — assign later.",
    );
  }, [eligibleStaff, staffId, serviceId, eligibleOverride]);

  const activeStaffId = staffId;
  const selectedStaff = eligibleStaff.find((m) => m.id === activeStaffId);

  const resolvedQaDuration = resolveBookingDuration({
    serviceDurationMinutes: selectedService?.duration_minutes ?? null,
  });

  useEffect(() => {
    if (!onDraftChange) return;
    if (bookingPhase === "confirmed") return;
    onDraftChange({
      customerId: resolvedCustomerId || null,
      serviceId: serviceId || null,
      locationId: locationId || null,
      staffId: activeStaffId,
      date,
      startIso: slot,
      durationMinutes: resolvedQaDuration.minutes,
      durationSource: resolvedQaDuration.source,
      durationIsOverride: false,
      bookingSource: "reception",
    });
  }, [
    onDraftChange,
    bookingPhase,
    resolvedCustomerId,
    serviceId,
    locationId,
    activeStaffId,
    date,
    slot,
    resolvedQaDuration.minutes,
    resolvedQaDuration.source,
  ]);

  useEffect(() => {
    if (state.error) {
      submitGuardRef.current = false;
      setBookingPhase("draft");
      toast(state.error, "error");
    }
    if (state.success) {
      const when = slot
        ? `${formatBusinessDate(slot, { timezone: bookingTimezone }, { weekday: "short", month: "short", day: "numeric" })} · ${formatBusinessTime(slot, { timezone: bookingTimezone })} · Studio time: ${timezoneLabel(bookingTimezone)} (${bookingTimezone})`
        : "appointment";
      const serviceLabel = selectedService?.name ?? "Service";
      const staffLabel = selectedStaff?.name ?? null;
      const duration = resolvedQaDuration.minutes;
      const locationName =
        locations.find((l) => l.id === locationId)?.name ?? null;
      const apptId = state.appointmentId ?? null;

      setConfirmedAppointmentId(apptId);
      setConfirmedSummary({
        customerName: selectedCustomer?.name ?? "Customer",
        serviceName: serviceLabel,
        when,
        employeeName: staffLabel,
        durationMinutes: duration,
        locationName,
      });
      setConfirmedNotifications(state.notifications ?? []);
      setBookingPhase("confirmed");
      submitGuardRef.current = true;
      draftRefCleared();

      writeBookingPreferences({
        serviceId,
        staffId: activeStaffId || undefined,
        locationId,
      });
      toast(
        state.success,
        state.payment?.status === "failed" ? "error" : "success",
      );
      if (apptId) onAppointmentConfirmed?.(apptId);
      onSuccess();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- toast on action result only
  }, [state.error, state.success, state.appointmentId]);

  function draftRefCleared() {
    onDraftChange?.({
      customerId: null,
      serviceId: null,
      locationId: null,
      staffId: null,
      date: null,
      startIso: null,
      durationMinutes: null,
      durationSource: null,
      durationIsOverride: false,
      bookingSource: "reception",
    });
  }

  function startBookAnother(retainCustomer: boolean) {
    submitGuardRef.current = false;
    setBookingPhase("draft");
    setConfirmedAppointmentId(null);
    setConfirmedSummary(null);
    setConfirmedNotifications([]);
    setSlot(null);
    setServiceOverride(null);
    setStaffOverride(null);
    setLocationOverride(null);
    if (!retainCustomer) {
      setCustomerId("");
      onClearCustomer?.();
    }
    onStartNewDraft?.();
  }

  useEffect(() => {
    if (openCreateSignal <= 0) return;
    if (openCreateSignal === lastCreateSignal.current) return;
    lastCreateSignal.current = openCreateSignal;
    setShowCreate(true);
    setCreateSuccess(false);
  }, [openCreateSignal]);

  useEffect(() => {
    if (focusSignal <= 0 && !walkInMode && openCreateSignal <= 0) return;
    const t = window.setTimeout(() => {
      if (showCreate) firstNameRef.current?.focus();
      else if (!resolvedCustomerId) customerRef.current?.focus();
      else serviceRef.current?.focus();
    }, 0);
    return () => window.clearTimeout(t);
  }, [
    focusSignal,
    walkInMode,
    showCreate,
    resolvedCustomerId,
    openCreateSignal,
  ]);

  useEffect(() => {
    if (!showCreate || createSuccess) return;
    const t = window.setTimeout(() => firstNameRef.current?.focus(), 0);
    return () => window.clearTimeout(t);
  }, [showCreate, createSuccess]);

  const loadSlots = useCallback(
    async (svcId: string, stfId: string, day: string) => {
      if (!locationId) return [];
      if (stfId) {
        return getDashboardAvailableSlots(
          svcId,
          stfId,
          day,
          undefined,
          locationId || undefined,
        );
      }
      // Unassigned — union of eligible employees (deduped by start).
      const result = await previewBookingSheetAvailability({
        serviceId: svcId,
        staffId: "",
        locationId: locationId || "",
        date: day,
        staffOptions: eligibleStaff.map((m) => ({ id: m.id, name: m.name })),
      });
      return result.slots.map((s) => s.start);
    },
    [locationId, eligibleStaff],
  );

  const emailError =
    emailTouched && newEmail.trim() && !isEligibleCustomerEmail(newEmail)
      ? "Enter a valid email address, or leave it empty and use a phone number."
      : fieldErrors.email ?? null;

  const needsNamedEmployee =
    !OPTIONAL_STAFF_PERSISTENCE_ENABLED &&
    isUnassignedStaffSelection(activeStaffId);

  const missingHints = [
    !resolvedCustomerId ? "customer" : null,
    !locationId ? "location" : null,
    !serviceId ? "service" : null,
    !slot ? "time slot" : null,
    needsNamedEmployee ? "employee" : null,
  ].filter(Boolean) as string[];

  const canBook =
    bookingPhase === "draft" &&
    !!resolvedCustomerId &&
    !!locationId &&
    !!serviceId &&
    !!slot &&
    !needsNamedEmployee &&
    !pending &&
    !submitGuardRef.current;

  // A warning only answers the contact that produced it. Editing the phone or
  // email retires the chooser, so a candidate found for one number can never
  // be used for another — including when a slow response lands late.
  const newContactKey = contactIdentityKey({
    email: newEmail,
    phone: newPhone,
  });
  const activeWarning =
    phoneWarning && phoneWarning.contactKey === newContactKey
      ? phoneWarning
      : null;
  const staleWarning = phoneWarning !== null && activeWarning === null;

  function resetCreateFields() {
    setFirstName("");
    setLastName("");
    setNewEmail("");
    setNewPhone("");
    setNewNotes("");
    setEmailTouched(false);
    setFieldErrors({});
    setPhoneWarning(null);
  }

  async function handleQuickCreate(acknowledgedContactKey?: string) {
    const errors: { firstName?: string; email?: string } = {};
    if (!firstName.trim()) {
      errors.firstName = "First name is required.";
    }
    setEmailTouched(true);
    if (newEmail.trim() && !isEligibleCustomerEmail(newEmail)) {
      errors.email = "Enter a valid email address, or leave it empty and use a phone number.";
    } else if (!newEmail.trim() && !isUsablePhone(newPhone)) {
      errors.email = CONTACT_REQUIRED_MESSAGE;
    }
    setFieldErrors(errors);
    if (errors.firstName) {
      firstNameRef.current?.focus();
      return;
    }
    if (errors.email) {
      emailRef.current?.focus();
      return;
    }

    const fullName = [firstName.trim(), lastName.trim()]
      .filter(Boolean)
      .join(" ");

    const submittedKey = contactIdentityKey({
      email: newEmail,
      phone: newPhone,
    });
    setCreating(true);
    const result = await quickCreateCustomer({
      name: fullName,
      email: newEmail,
      phone: newPhone || undefined,
      notes: newNotes || undefined,
      createSeparatePerson: acknowledgedContactKey !== undefined,
      acknowledgedContactKey,
    });
    setCreating(false);
    if (result.emailMatches && result.emailMatches.length > 0) {
      setPhoneWarning(null);
      setFieldErrors({
        email: result.error ?? "A customer with this email already exists.",
      });
      emailRef.current?.focus();
      return;
    }
    if (result.phoneMatches && result.phoneMatches.length > 0) {
      setPhoneWarning({
        contactKey: result.warnedContactKey ?? submittedKey,
        matches: result.phoneMatches,
      });
      return;
    }
    if (result.error || !result.customerId) {
      setPhoneWarning(null);
      toast(result.error ?? "Could not create customer.", "error");
      return;
    }
    const created: Customer = {
      id: result.customerId,
      business_id: "",
      name: fullName,
      email: result.email ?? null,
      phone: result.phone ?? null,
      notes: newNotes.trim() || null,
      tags: [],
      referral_source: null,
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    };
    setExtraCustomers((prev) => [...prev, created]);
    setCustomerId(result.customerId);
    setCreateSuccess(true);
    setPhoneWarning(null);
    pushRecentCustomer(created);
    onCustomerCreated?.(created);

    window.setTimeout(() => {
      setShowCreate(false);
      setCreateSuccess(false);
      resetCreateFields();
      serviceRef.current?.focus();
    }, 700);
  }

  function onBookingKeyDown(e: React.KeyboardEvent) {
    if (!(e.metaKey || e.ctrlKey) || e.key !== "Enter") return;
    if (!canBook || showCreate) return;
    e.preventDefault();
    formRef.current?.requestSubmit();
  }

  return (
    <section className="space-y-3" onKeyDown={onBookingKeyDown}>
      <div className="flex items-baseline justify-between gap-2">
        <h3 className="ds-section-title text-sm">
          {walkInMode ? "Walk-in" : "Book"}
        </h3>
        {canBook ? (
          <span className="text-[10px] text-muted-foreground">⌘↵ save</span>
        ) : null}
      </div>

      {bookingPhase === "confirmed" && confirmedSummary ? (
        <div
          className="space-y-3 rounded-[var(--radius-md)] border border-success/30 bg-success/5 px-3 py-4 animate-success-pop"
          role="status"
        >
          <div className="flex items-start gap-2">
            <CheckCircle2
              className="mt-0.5 size-5 shrink-0 text-success"
              aria-hidden
            />
            <div className="min-w-0">
              <p className="text-sm font-semibold">Appointment confirmed</p>
              <p className="mt-1 text-sm font-medium">
                {confirmedSummary.serviceName}
              </p>
              <p className="text-sm text-muted-foreground">
                {confirmedSummary.when}
                {confirmedSummary.durationMinutes != null
                  ? ` · ${confirmedSummary.durationMinutes} min`
                  : ""}
              </p>
              <dl className="mt-2 space-y-1 text-xs text-muted-foreground">
                <div>
                  Customer ·{" "}
                  <span className="text-foreground">
                    {confirmedSummary.customerName}
                  </span>
                </div>
                <div>
                  Employee ·{" "}
                  <span className="text-foreground">
                    {confirmedSummary.employeeName ?? "To be assigned"}
                  </span>
                </div>
                {confirmedSummary.locationName ? (
                  <div>
                    Location ·{" "}
                    <span className="text-foreground">
                      {confirmedSummary.locationName}
                    </span>
                  </div>
                ) : null}
              </dl>
            </div>
          </div>
          {state.payment?.status === "recorded" ? (
            <div
              className="rounded-[var(--radius-md)] border border-success/30 bg-success/10 px-3 py-2 text-xs text-success"
              role="status"
            >
              <p className="font-semibold">Payment recorded</p>
              <p className="mt-0.5">
                {state.payment.amountCents != null
                  ? formatMoneyCents(state.payment.amountCents, currency)
                  : "Payment"}
                {state.payment.kind
                  ? ` ${state.payment.kind}`
                  : ""}
                {state.payment.methodLabel
                  ? ` · ${state.payment.methodLabel}`
                  : ""}
              </p>
            </div>
          ) : state.payment?.status === "failed" ? (
            <div
              className="rounded-[var(--radius-md)] border border-destructive/30 bg-destructive/10 px-3 py-2 text-xs text-destructive"
              role="alert"
            >
              <p className="font-semibold">
                {state.payment.transactionId
                  ? "Appointment booked — payment recorded; sync needs review"
                  : "Appointment booked — payment NOT recorded"}
              </p>
              <p className="mt-0.5">
                {state.payment.detail ?? "Payment could not be recorded."}
                {state.payment.canRetry
                  ? " Open the appointment and use Collect payment to retry."
                  : ""}
              </p>
            </div>
          ) : null}
          {confirmedAppointmentId && confirmedNotifications.length > 0 ? (
            <BookingNotificationStatus
              appointmentId={confirmedAppointmentId}
              initial={confirmedNotifications}
            />
          ) : null}
          <div className="flex flex-col gap-2">
            {confirmedAppointmentId ? (
              <Button
                type="button"
                className="w-full"
                onClick={() =>
                  onViewAppointment?.(confirmedAppointmentId)
                }
              >
                View appointment
              </Button>
            ) : null}
            <Button
              type="button"
              variant="outline"
              className="w-full"
              onClick={() => startBookAnother(false)}
            >
              Book another
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="w-full text-xs"
              onClick={() => startBookAnother(true)}
            >
              Book another for {confirmedSummary.customerName}
            </Button>
          </div>
        </div>
      ) : null}

      {bookingPhase === "confirmed" ? null : createSuccess ? (
        <div
          className="flex flex-col items-center gap-2 rounded-[var(--radius-md)] border border-border bg-muted/30 px-3 py-5 animate-success-pop"
          role="status"
        >
          <CheckCircle2 className="h-8 w-8 text-primary" aria-hidden="true" />
          <p className="text-sm font-medium">Customer added</p>
          <p className="text-xs text-muted-foreground">Continuing to booking…</p>
        </div>
      ) : !showCreate ? (
        <div className="space-y-2">
          {selectedCustomer ? (
            <div className="flex items-center gap-2 rounded-[var(--radius-md)] border border-border bg-muted/30 px-3 py-2 transition-colors hover:border-border/80">
              <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-primary text-xs font-semibold text-primary-foreground">
                {selectedCustomer.name.charAt(0).toUpperCase()}
              </span>
              <div className="min-w-0 flex-1">
                <p className="truncate text-sm font-medium">
                  {selectedCustomer.name}
                </p>
                <p className="truncate text-[11px] text-muted-foreground">
                  {selectedCustomer.phone
                    ? `${selectedCustomer.phone} · `
                    : ""}
                  {selectedCustomer.email}
                </p>
              </div>
              <div className="flex shrink-0 flex-col items-end gap-0.5">
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  className="h-7 px-2 text-xs"
                  onClick={() => {
                    setCustomerId("");
                    onClearCustomer?.();
                  }}
                >
                  Change
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  className="h-7 px-2 text-xs text-muted-foreground"
                  onClick={() => {
                    setShowCreate(true);
                    setCreateSuccess(false);
                  }}
                >
                  Add new
                </Button>
              </div>
            </div>
          ) : (
            <>
              <Label htmlFor="qa_customer">Customer</Label>
              <Select
                ref={customerRef}
                id="qa_customer"
                value={resolvedCustomerId}
                onChange={(e) => setCustomerId(e.target.value)}
              >
                <option value="">Select or search above…</option>
                {customers.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </Select>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="h-8 px-2 text-xs text-muted-foreground"
                onClick={() => {
                  setShowCreate(true);
                  setCreateSuccess(false);
                }}
              >
                <UserRound className="h-3.5 w-3.5" />
                Add new customer
              </Button>
            </>
          )}
        </div>
      ) : (
        <div className="space-y-2.5 rounded-[var(--radius-md)] border border-dashed border-primary/30 bg-accent/20 p-3 animate-fade-in-up"
          style={{ animationDuration: "220ms" }}
        >
          <p className="text-xs font-medium text-foreground">New customer</p>
          <div className="grid grid-cols-2 gap-2">
            <div className="space-y-1.5">
              <Label htmlFor="qa_first_name">First name</Label>
              <Input
                ref={firstNameRef}
                id="qa_first_name"
                value={firstName}
                onChange={(e) => {
                  setFirstName(e.target.value);
                  if (fieldErrors.firstName) {
                    setFieldErrors((prev) => ({ ...prev, firstName: undefined }));
                  }
                }}
                autoFocus
                placeholder="First"
                aria-invalid={!!fieldErrors.firstName}
                onKeyDown={(e) => {
                  if (e.key === "Escape") {
                    e.preventDefault();
                    setShowCreate(false);
                    resetCreateFields();
                  }
                  focusNext(e, lastNameRef.current);
                }}
              />
              {fieldErrors.firstName ? (
                <p className="text-xs text-destructive" role="alert">
                  {fieldErrors.firstName}
                </p>
              ) : null}
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="qa_last_name">Last name</Label>
              <Input
                ref={lastNameRef}
                id="qa_last_name"
                value={lastName}
                onChange={(e) => setLastName(e.target.value)}
                placeholder="Last"
                onKeyDown={(e) => {
                  if (e.key === "Escape") {
                    e.preventDefault();
                    setShowCreate(false);
                    resetCreateFields();
                  }
                  focusNext(e, phoneRef.current);
                }}
              />
            </div>
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="qa_new_phone">Phone</Label>
            <Input
              ref={phoneRef}
              id="qa_new_phone"
              type="tel"
              inputMode="tel"
              autoComplete="tel"
              value={newPhone}
              onChange={(e) => {
                setNewPhone(formatPhoneInput(e.target.value));
                if (fieldErrors.email) {
                  setFieldErrors((prev) => ({ ...prev, email: undefined }));
                }
              }}
              placeholder="(555) 123-4567"
              onKeyDown={(e) => {
                if (e.key === "Escape") {
                  e.preventDefault();
                  setShowCreate(false);
                  resetCreateFields();
                }
                focusNext(e, emailRef.current);
              }}
            />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="qa_new_email">Email</Label>
            <Input
              ref={emailRef}
              id="qa_new_email"
              type="email"
              autoComplete="email"
              value={newEmail}
              onChange={(e) => {
                setNewEmail(e.target.value);
                if (fieldErrors.email) {
                  setFieldErrors((prev) => ({ ...prev, email: undefined }));
                }
              }}
              onBlur={() => setEmailTouched(true)}
              placeholder="name@email.com"
              aria-invalid={!!emailError}
              aria-describedby={emailError ? "qa-email-error" : "qa-contact-hint"}
              onKeyDown={(e) => {
                if (e.key === "Escape") {
                  e.preventDefault();
                  setShowCreate(false);
                  resetCreateFields();
                }
                focusNext(e, notesRef.current);
              }}
            />
            {emailError ? (
              <p id="qa-email-error" className="text-xs text-destructive" role="alert">
                {emailError}
              </p>
            ) : (
              <p id="qa-contact-hint" className="text-xs text-muted-foreground">
                A phone number or email is how you reach this customer. Either one is enough.
              </p>
            )}
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="qa_new_notes">Notes</Label>
            <Textarea
              ref={notesRef}
              id="qa_new_notes"
              value={newNotes}
              onChange={(e) => setNewNotes(e.target.value)}
              placeholder="Allergies, preferences…"
              rows={2}
              className="min-h-[4rem] resize-none"
              onKeyDown={(e) => {
                if (e.key === "Escape") {
                  e.preventDefault();
                  setShowCreate(false);
                  resetCreateFields();
                }
                if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
                  e.preventDefault();
                  void handleQuickCreate();
                }
              }}
            />
            <p className="text-[10px] text-muted-foreground">
              Enter moves fields · ⌘Enter saves
            </p>
          </div>
          {activeWarning ? (
            <div className="space-y-2 rounded-[var(--radius-md)] border border-border bg-card p-2" role="status">
              <p className="text-xs text-muted-foreground">{SHARED_PHONE_WARNING}</p>
              <ul className="space-y-2">
                {activeWarning.matches.map((match) => (
                  <li key={match.id} className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
                    <span className="min-w-0 truncate text-sm">
                      {match.name}
                      <span className="text-muted-foreground">
                        {" "}
                        · {customerEmailLabel(match.email)}
                        {match.phone ? ` · ${match.phone}` : ""}
                      </span>
                    </span>
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      onClick={() => {
                        const chosen: Customer = {
                          id: match.id,
                          business_id: "",
                          name: match.name,
                          email: match.email,
                          phone: match.phone,
                          notes: null,
                          tags: [],
                          referral_source: null,
                          created_at: new Date().toISOString(),
                          updated_at: new Date().toISOString(),
                        };
                        setExtraCustomers((prev) =>
                          prev.some((c) => c.id === chosen.id) ? prev : [...prev, chosen],
                        );
                        setCustomerId(chosen.id);
                        setPhoneWarning(null);
                        setShowCreate(false);
                        pushRecentCustomer(chosen);
                        onCustomerCreated?.(chosen);
                      }}
                    >
                      Use this customer
                    </Button>
                  </li>
                ))}
              </ul>
              <Button
                type="button"
                size="sm"
                variant="secondary"
                disabled={creating}
                onClick={() => void handleQuickCreate(activeWarning.contactKey)}
              >
                Create separate person
              </Button>
            </div>
          ) : staleWarning ? (
            <p className="text-xs text-muted-foreground" role="status">
              The contact details changed, so the earlier shared-phone match no
              longer applies. Save again to check the new number.
            </p>
          ) : null}
          <div className="flex gap-2 pt-1">
            <Button
              type="button"
              size="sm"
              className="flex-1"
              disabled={creating || !firstName.trim()}
              onClick={() => void handleQuickCreate()}
            >
              {creating ? "Saving…" : "Save & book"}
            </Button>
            <Button
              type="button"
              size="sm"
              variant="ghost"
              onClick={() => {
                setShowCreate(false);
                resetCreateFields();
              }}
            >
              Cancel
            </Button>
          </div>
        </div>
      )}

      {bookingPhase !== "confirmed" ? (
      <form
        ref={formRef}
        action={(fd) => {
          if (submitGuardRef.current || bookingPhase !== "draft") return;
          submitGuardRef.current = true;
          setBookingPhase("confirming");
          formAction(fd);
        }}
        className="space-y-3"
      >
        <input type="hidden" name="customer_id" value={resolvedCustomerId} />
        <input type="hidden" name="service_id" value={serviceId} />
        <input type="hidden" name="staff_id" value={activeStaffId} />
        <input type="hidden" name="location_id" value={locationId} />
        <input type="hidden" name="start_time" value={slot ?? ""} />
        <input type="hidden" name="status" value="confirmed" />

        <div className="grid gap-3 sm:grid-cols-1">
          {locations.length > 1 && (
            <div className="space-y-1.5">
              <Label htmlFor="qa_location">Location</Label>
              <Select
                id="qa_location"
                value={locationId}
                onChange={(e) => {
                  setLocationOverride(e.target.value);
                  setSlot(null);
                  writeBookingPreferences({ locationId: e.target.value });
                }}
              >
                {!locationId && <option value="">Choose a location</option>}
                {locations.map((l) => (
                  <option key={l.id} value={l.id}>
                    {l.name}
                  </option>
                ))}
              </Select>
            </div>
          )}

          <div className="space-y-1.5">
            <Label htmlFor="qa_service">Service</Label>
            <Select
              ref={serviceRef}
              id="qa_service"
              disabled={!locationId}
              value={serviceId}
              onChange={(e) => {
                setServiceOverride(e.target.value);
                setStaffOverride("");
                setSlot(null);
                writeBookingPreferences({ serviceId: e.target.value });
              }}
            >
              {activeServices.length === 0 && (
                <option value="">{locationId ? "No active services at this location" : "Choose a location first"}</option>
              )}
              {activeServices.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))}
            </Select>
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="qa_staff">Employee</Label>
            <Select
              id="qa_staff"
              disabled={!locationId}
              value={activeStaffId}
              onChange={(e) => {
                setStaffOverride(e.target.value);
                setSlot(null);
                setStaffEligibilityNote(null);
                writeBookingPreferences({ staffId: e.target.value || undefined });
              }}
            >
              <option value="">{locationId ? "Unassigned — assign later" : "Choose a location first"}</option>
              {eligibleStaff.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.name}
                </option>
              ))}
            </Select>
            {staffEligibilityNote ? (
              <p className="text-[11px] text-amber-800 dark:text-amber-200">
                {staffEligibilityNote}
              </p>
            ) : (
              <p className="text-[11px] text-muted-foreground">
                {!locationId
                  ? "Choose a location to see available employees."
                  : eligibleStaff.length === 0
                  ? "No employees are assigned to this service yet."
                  : "Choose an employee, or leave unassigned."}
              </p>
            )}
          </div>
        </div>

        {locationId && serviceId ? (
          <SlotPicker
            timezone={bookingTimezone}
            serviceId={serviceId}
            staffId={activeStaffId || "unassigned"}
            date={date}
            selectedSlot={slot}
            onDateChange={(d) => {
              setDate(d);
              setSlot(null);
            }}
            onSelectSlot={setSlot}
            loadSlots={(svcId, _stfId, day) =>
              loadSlots(svcId, activeStaffId, day)
            }
          />
        ) : (
          <p className="rounded-[var(--radius-md)] border border-dashed border-border bg-muted/20 px-3 py-2 text-xs text-muted-foreground">
            {locationId ? "Choose a service to continue." : "Choose a location to continue."}
            {OPTIONAL_STAFF_PERSISTENCE_ENABLED
              ? " Employee is optional."
              : ""}
          </p>
        )}

        <BookingSummaryCard
          timezone={bookingTimezone}
          startIso={slot}
          durationMinutes={resolvedQaDuration.minutes}
          serviceName={selectedService?.name ?? null}
          locationName={
            locations.find((l) => l.id === locationId)?.name ?? null
          }
          employeeName={selectedStaff?.name ?? null}
          customerName={selectedCustomer?.name ?? null}
          emptyHint="Choose a time above to continue."
        />

        {selectedService && qaCatalogPriceCents > 0 ? (
          <>
            <input
              type="hidden"
              name="payment_idempotency_key"
              value={paymentIdempotencyKey.current}
            />
            <BookingPaymentSection
              catalogPriceCents={qaCatalogPriceCents}
              serviceTaxRateBps={selectedService.tax_rate_bps}
              taxRates={taxRates}
              depositCents={selectedService.deposit_cents}
              depositRequired={selectedService.deposit_required}
              currency={currency}
              value={paymentDraft}
              onChange={setPaymentDraft}
              defaultExpanded={qaDepositCents > 0}
              compact
            />
          </>
        ) : null}

        {needsNamedEmployee && slot && resolvedCustomerId && serviceId ? (
          <p
            className="rounded-[var(--radius-md)] border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-[12px] text-amber-950 dark:text-amber-100"
            role="status"
          >
            {RECEPTION_EMPLOYEE_REQUIRED_MESSAGE}
          </p>
        ) : null}

        <AlertMessage error={state.error} />

        {missingHints.length > 0 && !pending ? (
          <p className="text-[11px] text-muted-foreground" role="status">
            Still need {missingHints.join(", ")}.
          </p>
        ) : canBook ? (
          <p className="text-[11px] text-muted-foreground" role="status">
            Ready to confirm
            {selectedCustomer ? ` for ${selectedCustomer.name}` : ""}.
          </p>
        ) : null}

        <Button
          type="submit"
          className="w-full transition-transform active:scale-[0.99]"
          disabled={!canBook || pending}
        >
          {pending
            ? "Confirming appointment…"
            : walkInMode
              ? confirmButtonLabel(
                  paymentDraft.mode,
                  paymentDraft.mode === "none" ? 0 : paymentDraft.amountCents,
                  currency,
                ).replace("Confirm appointment", "Confirm walk-in")
              : canBook
                ? confirmButtonLabel(
                    paymentDraft.mode,
                    paymentDraft.mode === "none" ? 0 : paymentDraft.amountCents,
                    currency,
                  )
                : "Continue"}
        </Button>
      </form>
      ) : null}
    </section>
  );
}
