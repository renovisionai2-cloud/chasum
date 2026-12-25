"use client";
import { isStaffEligibleForLocation } from "@/lib/booking/eligible-staff";
import { isServiceOfferedAtLocation } from "@/lib/services/operator-catalog";

import { BookingConfirmation } from "@/components/booking/booking-confirmation";
import { BusinessContact } from "@/components/booking/business-contact";
import { AvailableTimeSelector } from "@/components/scheduling/available-time-selector";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { DateField } from "@/components/ui/date-field";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Logo } from "@/components/brand/logo";
import { Textarea } from "@/components/ui/textarea";
import {
  bookAppointment,
  getPublicSlotOptions,
  lookupPublicCustomer,
  type PublicSlotOption,
} from "@/lib/actions/public-booking";
import {
  OPTIONAL_STAFF_PERSISTENCE_ENABLED,
  PUBLIC_ANY_STAFF_UNAVAILABLE_MESSAGE,
} from "@/lib/booking/optional-staff";
import {
  businessDateChips,
  calendarDateInTimezone,
  formatCalendarDay,
} from "@/lib/business/datetime";
import { getBusinessTimezone, formatBusinessDate, formatBusinessTime } from "@/lib/locale";
import type {
  Business,
  Location,
  PublicBookingState,
  Service,
  StaffWithServices,
} from "@/lib/types/booking";
import { cn } from "@/lib/utils";
import { Check, ChevronLeft, Clock, Users } from "lucide-react";
import { useActionState, useEffect, useMemo, useState, useTransition } from "react";

type BookingPageProps = {
  business: Business;
  initialNow: string;
  locations: Location[];
  initialLocationId?: string;
  services: Service[];
  staff: StaffWithServices[];
  inviteCode?: string;
};

type Step =
  | "location"
  | "service"
  | "staff"
  | "date"
  | "time"
  | "details"
  | "review";

const STEP_ORDER: Step[] = [
  "location",
  "service",
  "staff",
  "date",
  "time",
  "details",
  "review",
];

/**
 * Public multi-step booking UI.
 * Slots still come from previewAvailableSlots (public channel).
 * Staff/Reception create+edit use BookingSheet. Public writes go through
 * bookAppointment → Booking Engine createBooking (named and any-staff).
 */
export function PublicBookingPage({
  business,
  initialNow,
  locations,
  initialLocationId,
  services,
  staff,
  inviteCode,
}: BookingPageProps) {
  const defaultLocation =
    locations.find((l) => l.id === initialLocationId) ??
    locations.find((l) => l.is_default) ??
    locations[0] ??
    null;

  const multiLocation = locations.length > 1;
  const visibleSteps = useMemo(
    () => STEP_ORDER.filter((s) => s !== "location" || multiLocation),
    [multiLocation],
  );

  const [step, setStep] = useState<Step>(multiLocation ? "location" : "service");
  const [selectedLocation, setSelectedLocation] = useState<Location | null>(
    defaultLocation,
  );
  const [selectedService, setSelectedService] = useState<Service | null>(null);
  const [selectedStaff, setSelectedStaff] = useState<StaffWithServices | null>(
    null,
  );
  const [anyStaff, setAnyStaff] = useState(false);
  const timezone = getBusinessTimezone({ timezone: business.timezone, locationTimezone: selectedLocation?.timezone });
  const [selectedDate, setSelectedDate] = useState(() => calendarDateInTimezone(initialNow, timezone));
  const dateChips = businessDateChips(initialNow, timezone);
  const [selectedSlot, setSelectedSlot] = useState<PublicSlotOption | null>(null);
  const [slotOptions, setSlotOptions] = useState<PublicSlotOption[]>([]);
  const [loadingSlots, startSlotLoad] = useTransition();
  const [customerName, setCustomerName] = useState("");
  const [customerEmail, setCustomerEmail] = useState("");
  const [customerPhone, setCustomerPhone] = useState("");
  const [notes, setNotes] = useState("");
  const [welcomeBack, setWelcomeBack] = useState(false);
  const [state, formAction, pending] = useActionState(
    bookAppointment,
    {} as PublicBookingState,
  );

  const locationServices = selectedLocation
    ? services.filter((service) =>
        isServiceOfferedAtLocation(service, selectedLocation.id),
      )
    : services;

  const availableStaff = useMemo(() => {
    if (!selectedService) return [];
    return staff.filter((member) => {
      if (
        selectedLocation &&
        !isStaffEligibleForLocation(member, selectedLocation.id)
      ) {
        return false;
      }
      return member.staff_services.some(
        (ss) => ss.service_id === selectedService.id,
      );
    });
  }, [staff, selectedLocation, selectedService]);

  const stepIndex = visibleSteps.indexOf(step);

  useEffect(() => {
    if (step !== "time" || !selectedService || !selectedDate) return;

    let cancelled = false;
    startSlotLoad(async () => {
      try {
        const options = await getPublicSlotOptions({
          slug: business.slug,
          serviceId: selectedService.id,
          date: selectedDate,
          locationId: selectedLocation?.id,
          staffId: anyStaff ? null : selectedStaff?.id,
        });
        if (!cancelled) {
          setSlotOptions(options);
          setSelectedSlot((prev) =>
            prev &&
            options.some(
              (o) => o.start === prev.start && o.staffId === prev.staffId,
            )
              ? prev
              : null,
          );
        }
      } catch {
        if (!cancelled) {
          setSlotOptions([]);
          setSelectedSlot(null);
        }
      }
    });

    return () => {
      cancelled = true;
    };
  }, [
    step,
    selectedService,
    selectedDate,
    selectedLocation?.id,
    selectedStaff?.id,
    anyStaff,
    business.slug,
    availableStaff,
  ]);

  async function handleEmailBlur() {
    const email = customerEmail.trim();
    if (!email.includes("@")) return;
    const result = await lookupPublicCustomer(business.slug, email);
    if (result.found) {
      setWelcomeBack(true);
      if (result.name && !customerName.trim()) setCustomerName(result.name);
      if (result.phone && !customerPhone.trim()) setCustomerPhone(result.phone);
    } else {
      setWelcomeBack(false);
    }
  }

  function resetFlow() {
    setStep(multiLocation ? "location" : "service");
    setSelectedService(null);
    setSelectedStaff(null);
    setAnyStaff(false);
    setSelectedSlot(null);
    setCustomerName("");
    setCustomerEmail("");
    setCustomerPhone("");
    setNotes("");
    setWelcomeBack(false);
    window.location.reload();
  }

  if (state.success && state.reference && state.summary) {
    return (
      <BookingConfirmation
        business={business}
        reference={state.reference}
        summary={state.summary}
        emailQueued={state.emailQueued}
        onBookAnother={resetFlow}
      />
    );
  }

  const resolvedStaffName = anyStaff
    ? "Any available staff"
    : (selectedStaff?.name ?? selectedSlot?.staffName ?? "—");

  return (
    <div className="flex min-h-screen flex-col bg-background">
      {business.cover_url && (
        <div className="relative h-36 w-full overflow-hidden sm:h-44">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            src={business.cover_url}
            alt=""
            className="h-full w-full object-cover"
          />
          <div className="absolute inset-0 bg-gradient-to-t from-background/80 to-transparent" />
        </div>
      )}
      <header className="border-b border-border bg-card px-4 py-4 sm:px-6">
        <div className="mx-auto flex max-w-2xl items-center justify-between gap-4">
          <div className="flex min-w-0 items-center gap-3">
            {business.logo_url ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img
                src={business.logo_url}
                alt=""
                className="h-11 w-11 shrink-0 rounded-xl object-cover"
              />
            ) : (
              <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-primary text-sm font-semibold text-primary-foreground">
                {business.name.charAt(0)}
              </span>
            )}
            <div className="min-w-0">
              <h1 className="truncate text-lg font-semibold sm:text-xl">
                {business.name}
              </h1>
              <p className="truncate text-sm text-muted-foreground">
                {selectedLocation
                  ? `${selectedLocation.name} · Book online`
                  : "Book an appointment"}
              </p>
            </div>
          </div>
          <Logo showText={false} href={null} />
        </div>
        {business.description && step === (multiLocation ? "location" : "service") && (
          <p className="mx-auto mt-4 max-w-2xl text-sm text-muted-foreground">
            {business.description}
          </p>
        )}
      </header>

      <main className="mx-auto w-full min-w-0 max-w-2xl px-4 py-6 sm:px-6 sm:py-8">
        <div className="mb-8 flex items-center gap-1.5 sm:gap-2">
          {visibleSteps.map((s, i) => (
            <div
              key={s}
              className={cn(
                "h-1.5 flex-1 rounded-full transition-colors",
                stepIndex >= i ? "bg-primary" : "bg-muted",
              )}
              aria-hidden="true"
            />
          ))}
        </div>

        {step === "location" && multiLocation && (
          <section className="space-y-4">
            <h2 className="text-lg font-semibold">Choose a location</h2>
            <div className="grid gap-3">
              {locations.map((location) => (
                <button
                  key={location.id}
                  type="button"
                  onClick={() => {
                    setSelectedLocation(location);
                    setSelectedDate(calendarDateInTimezone(initialNow, getBusinessTimezone({ timezone: business.timezone, locationTimezone: location.timezone })));
                    setSelectedService(null);
                    setSelectedStaff(null);
                    setAnyStaff(false);
                    setSelectedSlot(null);
                    setStep("service");
                  }}
                  className="rounded-2xl border border-border bg-card p-4 text-left transition-colors hover:border-primary/50 hover:bg-accent/30"
                >
                  <p className="font-medium">{location.name}</p>
                  {(location.address_line1 || location.city) && (
                    <p className="mt-1 text-sm text-muted-foreground">
                      {[location.address_line1, location.city, location.state]
                        .filter(Boolean)
                        .join(", ")}
                    </p>
                  )}
                </button>
              ))}
            </div>
          </section>
        )}

        {step === "service" && (
          <section className="space-y-4">
            {multiLocation && (
              <BackButton onClick={() => setStep("location")} label="Change location" />
            )}
            <h2 className="text-lg font-semibold">Select a service</h2>
            {locationServices.length === 0 ? (
              <div className="rounded-2xl border border-border bg-card p-5 text-center">
                <p className="font-medium">No online services are offered at this location yet.</p>
                <p className="mt-1 text-sm text-muted-foreground">
                  Choose another Location or contact the business for help.
                </p>
              </div>
            ) : (
              <div className="grid gap-3">
                {locationServices.map((service) => (
                <button
                  key={service.id}
                  type="button"
                  onClick={() => {
                    setSelectedService(service);
                    setSelectedStaff(null);
                    setAnyStaff(false);
                    setSelectedSlot(null);
                    setStep("staff");
                  }}
                  className="rounded-2xl border border-border bg-card p-4 text-left transition-colors hover:border-primary/50 hover:bg-accent/30"
                >
                  <div className="flex items-center gap-3">
                    <span
                      className="h-3 w-3 shrink-0 rounded-full"
                      style={{ backgroundColor: service.color }}
                    />
                    <div className="min-w-0 flex-1">
                      <p className="font-medium">{service.name}</p>
                      <p className="text-sm text-muted-foreground">
                        {service.duration_minutes} min · $
                        {Number(service.price).toFixed(2)}
                      </p>
                    </div>
                    <Clock className="h-4 w-4 shrink-0 text-muted-foreground" />
                  </div>
                  {service.description && (
                    <p className="mt-2 text-sm text-muted-foreground">
                      {service.description}
                    </p>
                  )}
                  {service.preparation_instructions && (
                    <p className="mt-2 text-xs text-muted-foreground">
                      Prep: {service.preparation_instructions}
                    </p>
                  )}
                </button>
                ))}
              </div>
            )}
          </section>
        )}

        {step === "staff" && selectedService && (
          <section className="space-y-4">
            <BackButton onClick={() => setStep("service")} />
            <h2 className="text-lg font-semibold">Choose staff</h2>
            {availableStaff.length > 0 ? (
              <p className="text-sm text-muted-foreground">
                Pick a specific team member, or choose Any available staff — we will
                assign someone later.
              </p>
            ) : null}
            {selectedService.preparation_instructions && (
              <p className="rounded-[var(--radius-md)] border border-border bg-muted/40 p-3 text-sm text-muted-foreground">
                <strong className="text-foreground">Preparation:</strong>{" "}
                {selectedService.preparation_instructions}
              </p>
            )}
            {availableStaff.length === 0 ? (
              <div className="rounded-2xl border border-border bg-card p-5 text-center">
                <p className="font-medium">No bookable staff are assigned to this service at this location.</p>
                <p className="mt-1 text-sm text-muted-foreground">
                  Choose another Service or Location, or contact the business for help.
                </p>
              </div>
            ) : (
              <>
                <button
                  type="button"
                  onClick={() => {
                    setAnyStaff(true);
                    setSelectedStaff(null);
                    setSelectedSlot(null);
                    setStep("date");
                  }}
                  className="flex w-full items-start gap-3 rounded-2xl border border-primary/40 bg-accent/20 p-4 text-left transition-colors hover:border-primary"
                >
                  <span className="flex h-12 w-12 shrink-0 items-center justify-center rounded-full bg-primary/15 text-primary">
                    <Users className="h-5 w-5" aria-hidden="true" />
                  </span>
                  <span>
                    <span className="block font-medium">Any available staff</span>
                    <span className="mt-0.5 block text-sm text-muted-foreground">
                      Show openings from every team member who offers this service here
                    </span>
                  </span>
                </button>
                <div className="grid gap-3">
                  {availableStaff.map((member) => (
                <button
                  key={member.id}
                  type="button"
                  onClick={() => {
                    setAnyStaff(false);
                    setSelectedStaff(member);
                    setSelectedSlot(null);
                    setStep("date");
                  }}
                  className="flex items-start gap-3 rounded-2xl border border-border bg-card p-4 text-left transition-colors hover:border-primary/50"
                >
                  <span
                    className="flex h-12 w-12 shrink-0 items-center justify-center overflow-hidden rounded-full text-sm font-semibold text-white"
                    style={{ backgroundColor: member.color }}
                  >
                    {member.photo_url ? (
                      // eslint-disable-next-line @next/next/no-img-element
                      <img
                        src={member.photo_url}
                        alt=""
                        className="h-full w-full object-cover"
                      />
                    ) : (
                      member.name.charAt(0)
                    )}
                  </span>
                  <div className="min-w-0">
                    <p className="font-medium">{member.name}</p>
                    <p className="text-sm text-muted-foreground">
                      {member.title ?? "Team member"}
                    </p>
                    {member.qualifications && (
                      <p className="mt-1 text-xs text-muted-foreground">
                        {member.qualifications}
                      </p>
                    )}
                    {member.biography && (
                      <p className="mt-2 text-sm text-muted-foreground">
                        {member.biography}
                      </p>
                    )}
                  </div>
                </button>
                  ))}
                </div>
              </>
            )}
          </section>
        )}

        {step === "date" && selectedService && (
          <section className="space-y-4">
            <BackButton onClick={() => setStep("staff")} />
            <h2 className="text-lg font-semibold">Select a date</h2>
            <div className="-mx-1 flex gap-2 overflow-x-auto px-1 pb-1">
              {dateChips.map((chip) => (
                <button
                  key={chip.value}
                  type="button"
                  onClick={() => {
                    setSelectedDate(chip.value);
                    setSelectedSlot(null);
                  }}
                  className={cn(
                    "flex w-14 shrink-0 flex-col items-center rounded-2xl border border-border bg-card px-2 py-3 text-center transition-colors",
                    selectedDate === chip.value &&
                      "border-primary bg-accent ring-1 ring-primary/30",
                  )}
                >
                  <span className="text-[10px] uppercase text-muted-foreground">
                    {chip.label}
                  </span>
                  <span className="text-lg font-semibold tabular-nums">
                    {chip.day}
                  </span>
                  <span className="text-[10px] text-muted-foreground">
                    {chip.month}
                  </span>
                </button>
              ))}
            </div>
            <div className="space-y-2">
              <DateField
                id="booking_date"
                label="Or pick another date"
                value={selectedDate}
                min={dateChips[0].value}
                onChange={(next) => {
                  setSelectedDate(next);
                  setSelectedSlot(null);
                }}
                onAfterSelect={() => setStep("time")}
              />
            </div>
            <Button
              type="button"
              className="w-full"
              disabled={!selectedDate}
              onClick={() => setStep("time")}
            >
              Continue to times
            </Button>
          </section>
        )}

        {step === "time" && selectedService && (
          <section className="space-y-4">
            <BackButton onClick={() => setStep("date")} />
            <h2 className="text-lg font-semibold">Select a time</h2>
            <p className="text-sm text-muted-foreground">
              {formatCalendarDay(selectedDate, { weekday: "long", month: "long", day: "numeric" })} ·{" "}
              {resolvedStaffName}
            </p>
            {anyStaff && !OPTIONAL_STAFF_PERSISTENCE_ENABLED ? (
              <p
                className="rounded-[var(--radius-md)] border border-amber-500/30 bg-amber-500/10 px-3 py-2.5 text-sm text-amber-950 dark:text-amber-100"
                role="status"
              >
                {PUBLIC_ANY_STAFF_UNAVAILABLE_MESSAGE}
              </p>
            ) : null}
            <AvailableTimeSelector
              timezone={timezone}
              slots={slotOptions.map((option) => ({ start: option.start }))}
              selectedStart={selectedSlot?.start ?? null}
              onSelect={(start) => {
                const match = slotOptions.find((o) => o.start === start) ?? null;
                setSelectedSlot(match);
              }}
              loading={loadingSlots}
              emptyMessage="No times are available on this date. Try another day or employee."
            />
            <Button
              type="button"
              className="w-full"
              disabled={
                !selectedSlot ||
                (anyStaff && !OPTIONAL_STAFF_PERSISTENCE_ENABLED)
              }
              onClick={() => setStep("details")}
            >
              Continue
            </Button>
          </section>
        )}

        {step === "details" && selectedService && selectedSlot && (
          <section className="space-y-4">
            <BackButton onClick={() => setStep("time")} />
            <h2 className="text-lg font-semibold">Your information</h2>
            {welcomeBack && (
              <p className="flex items-center gap-2 rounded-[var(--radius-md)] border border-success/30 bg-success/10 px-3 py-2 text-sm text-foreground">
                <Check className="h-4 w-4 text-success" aria-hidden="true" />
                Welcome back — we found your profile for this email.
              </p>
            )}
            <div className="space-y-4">
              <div className="space-y-2">
                <Label htmlFor="customer_email">Email</Label>
                <Input
                  id="customer_email"
                  type="email"
                  required
                  value={customerEmail}
                  onChange={(e) => setCustomerEmail(e.target.value)}
                  onBlur={() => void handleEmailBlur()}
                  autoComplete="email"
                />
              </div>
              <div className="space-y-2">
                <Label htmlFor="customer_name">Full name</Label>
                <Input
                  id="customer_name"
                  required
                  value={customerName}
                  onChange={(e) => setCustomerName(e.target.value)}
                  autoComplete="name"
                />
              </div>
              <div className="space-y-2">
                <Label htmlFor="customer_phone">Phone</Label>
                <Input
                  id="customer_phone"
                  type="tel"
                  value={customerPhone}
                  onChange={(e) => setCustomerPhone(e.target.value)}
                  autoComplete="tel"
                />
              </div>
              <div className="space-y-2">
                <Label htmlFor="notes">Notes (optional)</Label>
                <Textarea
                  id="notes"
                  value={notes}
                  onChange={(e) => setNotes(e.target.value)}
                  placeholder="Anything we should know?"
                  rows={3}
                />
              </div>
              <Button
                type="button"
                className="w-full"
                disabled={!customerName.trim() || !customerEmail.trim()}
                onClick={() => setStep("review")}
              >
                Review booking
              </Button>
            </div>
          </section>
        )}

        {step === "review" && selectedService && selectedSlot && (
          <section className="space-y-4">
            <BackButton onClick={() => setStep("details")} />
            <h2 className="text-lg font-semibold">Review & confirm</h2>
            <Card>
              <CardContent className="space-y-2 p-4 text-sm">
                <p>
                  <strong>{selectedService.name}</strong>
                </p>
                <p className="text-muted-foreground">
                  Staff:{" "}
                  {anyStaff
                    ? "Any available staff"
                    : (selectedSlot.staffName ?? selectedStaff?.name ?? "—")}
                </p>
                {anyStaff ? (
                  <p className="text-xs text-muted-foreground">
                    A team member will be assigned later — this does not confirm a
                    specific employee.
                  </p>
                ) : null}
                <p className="text-muted-foreground">
                  {formatBusinessDate(selectedSlot.start, { timezone }, { weekday: "long", month: "short", day: "numeric" })} at{" "}
                  {formatBusinessTime(selectedSlot.start, { timezone })}
                </p>
                {selectedLocation && (
                  <p className="text-muted-foreground">{selectedLocation.name}</p>
                )}
                <p className="pt-2 text-muted-foreground">
                  {customerName} · {customerEmail}
                  {customerPhone ? ` · ${customerPhone}` : ""}
                </p>
                {notes && (
                  <p className="text-muted-foreground">Notes: {notes}</p>
                )}
                <p className="pt-1 font-medium">
                  {selectedService.duration_minutes} min · $
                  {Number(selectedService.price).toFixed(2)}
                </p>
              </CardContent>
            </Card>

            {business.booking_policy && (
              <p className="rounded-xl border border-border bg-muted/30 p-3 text-xs text-muted-foreground">
                <strong className="text-foreground">Booking policy:</strong>{" "}
                {business.booking_policy}
              </p>
            )}
            {business.cancellation_policy && (
              <p className="rounded-xl border border-border bg-muted/30 p-3 text-xs text-muted-foreground">
                <strong className="text-foreground">Cancellation policy:</strong>{" "}
                {selectedService.cancellation_policy || business.cancellation_policy}
              </p>
            )}

            <form action={formAction} className="space-y-3">
              <input type="hidden" name="slug" value={business.slug} />
              <input type="hidden" name="invite_code" value={inviteCode ?? ""} />
              <input
                type="hidden"
                name="location_id"
                value={selectedLocation?.id ?? ""}
              />
              <input type="hidden" name="service_id" value={selectedService.id} />
              <input
                type="hidden"
                name="staff_id"
                value={anyStaff ? "" : (selectedSlot.staffId ?? "")}
              />
              <input
                type="hidden"
                name="any_staff"
                value={anyStaff ? "1" : "0"}
              />
              <input type="hidden" name="start_time" value={selectedSlot.start} />
              <input type="hidden" name="customer_name" value={customerName} />
              <input type="hidden" name="customer_email" value={customerEmail} />
              <input type="hidden" name="customer_phone" value={customerPhone} />
              <input type="hidden" name="notes" value={notes} />

              {state.error && (
                <p className="text-sm text-destructive">{state.error}</p>
              )}

              <Button type="submit" className="w-full" size="lg" disabled={pending}>
                {pending ? "Confirming…" : "Confirm booking"}
              </Button>
            </form>
          </section>
        )}
      </main>
      <BusinessContact business={business} className="mt-auto border-t border-border" />
    </div>
  );
}

function BackButton({
  onClick,
  label = "Back",
}: {
  onClick: () => void;
  label?: string;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground"
    >
      <ChevronLeft className="h-4 w-4" aria-hidden="true" />
      {label}
    </button>
  );
}
