import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AvailableTimeSelector } from '@/components/scheduling/available-time-selector';
import { AvailabilitySection } from '@/components/booking-sheet/availability-section';
import { BookingSummaryCard } from '@/components/booking/booking-summary-card';
import { TimelineSection } from '@/components/booking-sheet/timeline-section';
import type { AppointmentWithRelations } from '@/lib/types/booking';

// Run under both device-zone environments; browser tests cover real context emulation.
afterEach(() => { cleanup(); vi.restoreAllMocks(); });
describe('studio wall time preserves the selected UTC slot', () => {
  it.each([
    ['winter', '2026-12-29T16:45:00.000Z', 'America/Toronto'],
    ['summer', '2027-07-29T15:45:00.000Z', 'America/Toronto'],
    ['another location', '2026-12-29T18:45:00.000Z', 'America/Phoenix'],
  ])('%s: selector, summary and submitted choice agree', (_season, start, timezone) => {
    const onSelect = vi.fn();
    render(<><AvailableTimeSelector timezone={timezone} slots={[{start}]} selectedStart={null} onSelect={onSelect}/>
      <BookingSummaryCard timezone={timezone} startIso={start} durationMinutes={30}/></>);
    fireEvent.click(screen.getByRole('button', {name:'Available time'}));
    fireEvent.click(screen.getByRole('option', {name:'11:45 AM'}));
    expect(onSelect).toHaveBeenCalledExactlyOnceWith(start);
    expect(screen.getByRole('region', {name:'Selected appointment'})).toHaveTextContent('11:45 AM–12:15 PM');
    expect(screen.getByTestId('studio-timezone')).toHaveTextContent(timezone);
  });
  it('reacts to location-zone changes without changing slot identity', () => {
    const start = '2026-12-29T19:45:00.000Z', onSelect = vi.fn();
    const props = {slots:[{start}], selectedStart:start, onSelect};
    const view = render(<AvailableTimeSelector {...props} timezone="America/Toronto"/>);
    expect(screen.getByRole('button', {name:'Available time'})).toHaveTextContent('2:45 PM');
    view.rerender(<AvailableTimeSelector {...props} timezone="America/Phoenix"/>);
    expect(screen.getByRole('button', {name:'Available time'})).toHaveTextContent('12:45 PM');
    expect(onSelect).not.toHaveBeenCalled();
  });
  it('jump-to-selection uses the same studio group as slot rendering', async () => {
    const scrolled: string[] = [];
    Object.defineProperty(Element.prototype, 'scrollIntoView', {configurable:true, value:function(this:Element){scrolled.push(this.id);}});
    const start='2026-12-29T16:45:00.000Z';
    render(<AvailableTimeSelector id="studio-slots" timezone="America/Toronto" slots={[{start}]} selectedStart={start} onSelect={vi.fn()}/>);
    fireEvent.click(screen.getByRole('button', {name:'Available time'}));
    fireEvent.click(screen.getByRole('button', {name:'Jump to selection'}));
    await waitFor(()=>expect(scrolled).toEqual(['studio-slots-morning']));
    delete (Element.prototype as {scrollIntoView?: unknown}).scrollIntoView;
  });
  it('invalid-selection hints use studio time, not device time', () => {
    render(<AvailabilitySection timezone="America/Toronto" loading={false} availability={{slots:[{start:'2026-12-29T17:45:00Z',end:'2026-12-29T18:15:00Z',score:1}],emptyReason:null,alternativeStaff:[],alternativeDays:[]}} selectedSlot="2026-12-29T16:45:00Z" selectedSlotValid={false} onSelectSlot={vi.fn()} onPickStaff={vi.fn()} onPickDay={vi.fn()}/>);
    expect(screen.getByText(/is still selected/)).toHaveTextContent('11:45 AM');
    expect(screen.getByText(/already booked or unavailable/)).toHaveTextContent('11:45 AM');
  });
  it('summary uses studio civil date across UTC midnight', () => {
    render(<BookingSummaryCard timezone="America/Phoenix" startIso="2026-12-30T03:45:00Z" durationMinutes={30}/>);
    const summary=screen.getByRole('region', {name:'Selected appointment'});
    expect(summary).toHaveTextContent('Tuesday, December 29, 2026');
    expect(summary).toHaveTextContent('8:45 PM–9:15 PM');
  });
  it('current appointment timeline agrees with the saved location time', () => {
    const appointment={id:'synthetic',customer_id:null,start_time:'2026-12-29T16:45:00Z',end_time:'2026-12-29T17:15:00Z',status:'confirmed'} as AppointmentWithRelations;
    render(<TimelineSection timezone="America/Toronto" appointment={appointment} snapshot={null} loading={false} onLoadHistory={vi.fn()}/>);
    expect(screen.getByText(/11:45 AM/)).toHaveTextContent('11:45 AM – 12:15 PM');
  });
});
