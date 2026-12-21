import { z } from 'zod';
import { uuid, withRentalWindow } from './common';
import type { BookingStatus } from '../constants';
import { TERMS_VERSION } from '../terms';

export const availabilityQuerySchema = withRentalWindow(
  z.object({ startAt: z.coerce.date(), endAt: z.coerce.date(), pickup: uuid.optional(), return: uuid.optional() }),
);
export type AvailabilityQuery = z.infer<typeof availabilityQuerySchema>;

export const quoteRequestSchema = withRentalWindow(
  z.object({
    vehicleModelId: uuid,
    startAt: z.coerce.date(),
    endAt: z.coerce.date(),
    pickupLocationId: uuid,
    returnLocationId: uuid,
    couponCode: z.string().trim().toUpperCase().max(32).optional(),
  }),
);
export type QuoteRequestInput = z.infer<typeof quoteRequestSchema>;

export const createBookingSchema = quoteRequestSchema.safeExtend({
  expectedPayNowPaise: z.number().int().nonnegative().optional(),
  /**
   * Website: hold the bike without a payment order. The rider fills in their details first; POST /bookings/:id/order
   * opens the order when they pay. App 1.1.0 leaves it out and gets the order at once.
   */
  payLater: z.boolean().optional(),
});

/** Checkout: the rider accepts the rental terms before paying. Only the current version is accepted. */
export const acceptTermsSchema = z.object({
  termsVersion: z.string().max(20).refine((v) => v === TERMS_VERSION, { message: 'The rental terms have changed. Please read them again.' }),
});
export type CreateBookingInput = z.infer<typeof createBookingSchema>;

export const cancelBookingSchema = z.object({
  reason: z.string().trim().max(500).optional(),
});
export type CancelBookingInput = z.infer<typeof cancelBookingSchema>;

export const extendBookingSchema = z.object({ endAt: z.coerce.date() });
export type ExtendBookingInput = z.infer<typeof extendBookingSchema>;

export interface BookingDTO {
  id: string;
  code: string;
  status: BookingStatus;
  vehicleModelId: string;
  pickupLocationId: string;
  returnLocationId: string;
  startAt: string;
  endAt: string;
  holdExpiresAt: string | null;
  billableDays: number;
  kmIncluded: number;
  rentalPaise: number;
  discountPaise: number;
  feesPaise: number;
  taxPaise: number;
  depositPaise: number;
  totalPaise: number;
  couponCode: string | null;
  /** Duration discount applied at booking time (the coupon is the rest of discountPaise). */
  tierPct: number;
  /** Running slip number (S.No.), given when the payment is confirmed. */
  slipNo: number | null;
  termsVersion: string | null;
  termsAcceptedAt: string | null;
  /** GET /bookings/:id only: the unpaid Razorpay order while the hold lasts, so the app can resume paying. */
  pendingOrderId?: string | null;
}

/**
 * Paying at the Dorm Hub desk (owner, 21 December 2026). Only online payment reserves a bike ahead. At the desk the rider
 * still books on the website; staff record cash or UPI on that live hold (the rider shows the booking code).
 */
export const DESK_METHODS = ['CASH', 'UPI'] as const;
export const deskPaymentSchema = z.object({
  method: z.enum(DESK_METHODS),
  /** UPI reference or receipt number, so the till can be matched later. */
  reference: z.string().trim().max(60).optional(),
});
export type DeskPaymentInput = z.infer<typeof deskPaymentSchema>;

/** Live, real counts per model for honest "only N left" hints; never invented. */
export interface ModelDemandDTO { vehicleModelId: string; units: number; onRideNow: number; goingOutNext24h: number }
