import { z } from 'zod';
import type { StayType } from '../constants';

export const indianMobile = z.string().trim().regex(/^\+91[6-9]\d{9}$/, 'Enter a 10-digit Indian mobile number');
export const RELATIONSHIPS = ['Family', 'Friend', 'Partner', 'Colleague'] as const;

export const emergencyContactSchema = z.object({
  name: z.string().trim().min(2).max(80),
  phone: indianMobile,
  relationship: z.enum(RELATIONSHIPS),
});
export type EmergencyContact = z.infer<typeof emergencyContactSchema>;

const optionalText = (max: number) => z.string().trim().max(max).optional().transform((s) => (s ? s : undefined));

/** Facts about the person, reused on the next rental. Every field is optional here; check-in makes them required. */
export const riderProfileSchema = z.object({
  fatherName: optionalText(120),
  whatsappPhone: indianMobile.optional(),
  permanentAddress: optionalText(300),
  emergencyContact: emergencyContactSchema.optional(),
});
export type RiderProfileInput = z.infer<typeof riderProfileSchema>;

/** The slip's customer section for one booking (docs/RENTAL-SLIP-PICKUP-DESIGN.md §5). Father's name is optional. */
export const checkinSchema = z.object({
  fullName: z.string().trim().min(2).max(120),
  fatherName: optionalText(120),
  whatsappPhone: indianMobile,
  permanentAddress: z.string().trim().min(8, 'Enter your full address').max(300),
  emergencyContact: emergencyContactSchema,
  arrivingFrom: z.string().trim().min(2).max(120),
  stay: z.discriminatedUnion('type', [
    z.object({ type: z.literal('DORM_HUB'), roomNo: z.string().trim().min(1, 'Enter your room number').max(20) }),
    z.object({ type: z.literal('OTHER'), name: z.string().trim().min(2, 'Where are you staying?').max(160) }),
  ]),
  destination: z.string().trim().min(2).max(200),
});
export type CheckinInput = z.infer<typeof checkinSchema>;

export const STAY_LABEL: Record<StayType, string> = { DORM_HUB: 'Dorm Hub', OTHER: 'Elsewhere' };

/** What a booking still needs before the bike can be handed over. */
export type CheckinMissing = 'DETAILS' | 'DL' | 'ID';

export interface CheckinDTO {
  details: (CheckinInput & { completedVia: 'RIDER' | 'STAFF'; completedAt: string }) | null;
  /** Prefill from the rider profile and account when there are no details yet. */
  prefill: Partial<CheckinInput>;
  missing: CheckinMissing[];
  /** Both the licence and the ID are approved by staff. Riders may pay before this; the bike is handed over only after. */
  documentsApproved: boolean;
}

export interface RiderProfileDTO {
  fatherName: string | null; whatsappPhone: string | null; permanentAddress: string | null;
  emergencyContact: EmergencyContact | null;
}

/** Where to go from here; also polled by the rider's pickup page. No new booking statuses (R7). */
export interface PickupReadiness {
  checkin: 'DONE' | 'MISSING';
  documents: 'VERIFIED' | 'ON_FILE' | 'MISSING';
  handover: 'RECORDED' | 'WAITING';
  video: 'CONFIRMED' | 'WAITING' | 'RESEND';
  signature: 'SIGNED' | 'WAITING';
}
