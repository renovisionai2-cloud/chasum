import React, { useState } from 'react';
import { createRoot } from 'react-dom/client';
import { BookingSheet } from '@/components/booking-sheet/booking-sheet';
import { QuickAppointmentForm } from '@/components/reception/quick-appointment';
import { AppointmentDrawer } from '@/components/day-view/appointment-drawer';
import { DayAppointmentCard } from '@/components/day-view/appointment-card';
import '@/app/globals.css';
import type {AppointmentWithRelations} from '@/lib/types/booking';

const cfg = await fetch('/__fixture/config').then(r => r.json());
function App() {
  const [open, setOpen] = useState(false);
  const [quick, setQuick] = useState(false);
  const [editing, setEditing] = useState<AppointmentWithRelations | null>(null);
  const [saved, setSaved] = useState<AppointmentWithRelations | null>(null);
  const [drawer, setDrawer] = useState(false);
  async function refresh() {
    const data = await fetch('/__fixture/appointments').then(r => r.json());
    setSaved(data.at(-1) ?? null);
  }
  const common = { locations: cfg.locations, services: cfg.services, staff: cfg.staff, customers: cfg.customers,
    scope: { mode: 'single' as const, locationId: cfg.location.id }, currency:'cad', timezone:cfg.business.timezone,
    onSuccess: refresh };
  return <main className="mx-auto max-w-5xl space-y-4 p-4">
    <h1>GVM-TZ01 synthetic Reception fixture</h1>
    <button onClick={() => {setEditing(null);setOpen(true)}}>New appointment</button>{' '}
    <button onClick={() => setQuick(true)}>Quick appointment</button>{' '}
    <button onClick={refresh}>Read saved appointment</button>
    {saved && <button onClick={() => setDrawer(true)}>Open saved drawer</button>}
    {quick && <QuickAppointmentForm {...common} preselectedCustomerId={cfg.customers[0].id} defaultServiceId={cfg.services[0].id} defaultStaffId={cfg.staff[0].id} defaultSlotIso={cfg.seedStart} />}
    {saved && <><p data-testid="saved-id">{saved.id}</p><div data-testid="calendar" className="relative h-[800px]">
      <DayAppointmentCard appointment={saved} timezone={cfg.operationalTimezone} day={new Date(saved.start_time)} onSelect={() => setDrawer(true)}/>
    </div><button onClick={() => {setEditing(saved);setOpen(true)}}>Reschedule saved appointment</button></>}
    <BookingSheet {...common} channel="reception" open={open} onClose={() => setOpen(false)} appointment={editing} packages={[]}
      draft={{ date:cfg.date, locationId:cfg.location.id, serviceId:cfg.services[0].id, staffId:cfg.staff[0].id, customerId:cfg.customers[0].id }} />
    <AppointmentDrawer open={drawer} appointment={saved} locations={cfg.locations} timezone={cfg.operationalTimezone}
      onClose={() => setDrawer(false)} onEdit={a => {setDrawer(false);setEditing(a);setOpen(true)}} onStatusChange={async()=>{throw Error('Out of scope')}}
      onRescheduleRequest={a => {setDrawer(false);setEditing(a);setOpen(true)}} onRefresh={refresh}/>
  </main>;
}
createRoot(document.getElementById('root')!).render(<App/>);
