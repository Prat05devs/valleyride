'use client';

import type { BookingDTO } from '@valleyride/shared';
import { api, ApiError } from './api-client';
import { istInputToIso } from './when';

export const newIdempotencyKey = () => `w-${crypto.randomUUID()}`;

/**
 * Holds a bike for 15 minutes (POST /bookings) and returns the booking id for /checkout/[bookingId].
 * payLater: the hold is made without a Razorpay order; checkout asks for the rider's details first, then
 * POST /bookings/:id/order opens payment. Not logged in → /login, no licence or ID uploaded → /account/documents; both send the rider back afterwards.
 */
export async function holdBike(o: { modelId: string; pickup: string; returnTo: string; from: string; to: string; expectedPayNowPaise?: number; couponCode?: string }) {
  const body = { vehicleModelId: o.modelId, pickupLocationId: o.pickup, returnLocationId: o.returnTo || o.pickup, startAt: istInputToIso(o.from), endAt: istInputToIso(o.to), expectedPayNowPaise: o.expectedPayNowPaise, couponCode: o.couponCode || undefined, payLater: true };
  const fingerprint = JSON.stringify(body);
  const slot = 'valleyride:booking-attempt';
  let attempt: { fingerprint: string; key: string; bookingId?: string } | null = null;
  try { attempt = JSON.parse(sessionStorage.getItem(slot) ?? 'null'); } catch { /* private browser storage may be unavailable */ }
  if (!attempt || attempt.fingerprint !== fingerprint) {
    // The rider changed the trip: let go of the hold this browser made for the old one, but only while it is still
    // unpaid and payment was never opened on it. Holds per rider are capped, so changing dates must not use them up.
    if (attempt?.bookingId) await releaseAbandonedHold(attempt.bookingId);
    attempt = { fingerprint, key: newIdempotencyKey() };
  }
  try { sessionStorage.setItem(slot, JSON.stringify(attempt)); } catch { /* in-memory attempt still works */ }
  try {
    const res = await api.post<{ booking: BookingDTO; razorpayOrderId: string | null }>('/bookings', body, { idempotencyKey: attempt.key });
    try { sessionStorage.setItem(slot, JSON.stringify({ ...attempt, bookingId: res.booking.id })); } catch { /* unavailable storage */ }
    return res.booking.id;
  } catch (e) {
    // Not logged in → log in; no licence or ID on file → Documents. Both come back to this page with the same trip.
    if (e instanceof ApiError && (e.status === 401 || e.code === 'DOCUMENTS_REQUIRED')) {
      const next = new URL(window.location.href);
      next.searchParams.set('pickup', o.pickup);
      next.searchParams.set('return', o.returnTo || o.pickup);
      next.searchParams.set('from', o.from); next.searchParams.set('to', o.to);
      window.location.href = `${e.status === 401 ? '/login' : '/account/documents'}?next=${encodeURIComponent(next.pathname + next.search)}`;
      return null;
    }
    if (e instanceof ApiError && ['QUOTE_CHANGED', 'HOLD_EXPIRED'].includes(e.code)) { try { sessionStorage.removeItem(slot); } catch { /* unavailable storage */ } }
    throw e;
  }
}

async function releaseAbandonedHold(bookingId: string) {
  try {
    const b = await api.get<BookingDTO>(`/bookings/${bookingId}`);
    if (b.status === 'PENDING_PAYMENT' && !b.pendingOrderId) await api.post(`/bookings/${bookingId}/cancel`, {}, { idempotencyKey: newIdempotencyKey() });
  } catch { /* already gone, or not ours: nothing to release */ }
}
