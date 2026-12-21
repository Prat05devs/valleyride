import { z } from 'zod';
import { VEHICLE_PAPERS, VIDEO_ACTIONS, type SignMethod, type SignedOn, type VehiclePaper, type VideoStatus } from '../constants';
import type { ReturnCharges } from '../policy';
import { DESK_METHODS } from './booking';
import { emergencyContactSchema } from './checkin';

const photoKey = z.string().min(1).max(300);
/** Optional close-ups of existing marks; the rider's condition video replaces the six required angle photos (R5). */
const closeUps = z.array(z.object({ key: photoKey, label: z.string().max(40) })).max(12).default([]);

/** Staff, at the desk: readings, helmets and papers handed over, existing marks. The booking stays CONFIRMED. */
export const pickupHandoverSchema = z.object({
  odometerKm: z.number().int().min(0),
  fuelLevel: z.number().int().min(0).max(100).optional(),
  helmetsIssued: z.number().int().min(0).max(2),
  papers: z.array(z.enum(VEHICLE_PAPERS)).max(VEHICLE_PAPERS.length).default([]),
  photos: closeUps,
  damageNotes: z.string().trim().max(1000).optional(),
  licenceChecked: z.literal(true),
});
export type PickupHandoverInput = z.infer<typeof pickupHandoverSchema>;

/** Staff confirm (or ask again for) the rider's condition video. Any staff login, from anywhere. */
export const conditionVideoSchema = z.object({
  handoverType: z.enum(['PICKUP', 'RETURN']),
  action: z.enum(VIDEO_ACTIONS),
  /** The upload staff had on screen (file.uploadedAt); refused if the rider has replaced it since. */
  uploadedAt: z.string().datetime().optional(),
  note: z.string().trim().max(200).optional(),
}).refine((v) => v.action !== 'RESEND' || !!v.note, { message: 'Say what to fix', path: ['note'] });
export type ConditionVideoInput = z.infer<typeof conditionVideoSchema>;

/**
 * The rider signs the rental slip: accepts the terms and proves it is them with their account password (one-time
 * codes once a provider is set up, D19). App 1.1.0 still sends a drawn signature and an emergency contact; both stay
 * accepted until app 1.2 (§11 of the design).
 */
export const startRideSchema = z.object({
  acceptedTerms: z.literal(true),
  termsVersion: z.string().max(20).optional(),
  password: z.string().min(1).max(200).optional(),
  /** @deprecated app 1.1.0 */
  signaturePng: z.string().startsWith('data:image/png;base64,').max(400_000).optional(),
  /** @deprecated app 1.1.0 */
  conditionConfirmed: z.literal(true).optional(),
  /** @deprecated app 1.1.0: check-in now asks for it */
  emergencyContact: emergencyContactSchema.optional(),
}).refine((v) => !!v.password || !!v.signaturePng, { message: 'Confirm with your password', path: ['password'] });
export type StartRideInput = z.infer<typeof startRideSchema>;

/** Staff device: the rider types their own password on the desk phone (no phone of their own, or a dead battery). */
export const deskSignSchema = z.object({ acceptedTerms: z.literal(true), password: z.string().min(1).max(200) });

/** Customer: a mark on the bike that the staff missed. Staff add it before the ride starts. */
export const reportMarkSchema = z.object({ note: z.string().trim().min(3).max(500) });

/** Staff, at return: inspection, readings, helmets and papers back. Moves the booking to COMPLETED and refunds the deposit. */
export const returnHandoverSchema = z.object({
  odometerKm: z.number().int().min(0),
  fuelLevel: z.number().int().min(0).max(100).optional(),
  photos: closeUps,
  damageNotes: z.string().trim().max(1000).optional(),
  damagePaise: z.number().int().min(0).default(0),
  returnedAt: z.coerce.date().optional(),
  helmetsReturned: z.number().int().min(0).max(2),
  papersReturned: z.boolean(),
  /** Decided at the desk with the owner; only charged when papersReturned is false. */
  papersChargePaise: z.number().int().min(0).default(0),
  /** How the deposit was handed back at the desk (owner, 21 December 2026). */
  refundMethod: z.enum(DESK_METHODS).default('CASH'),
});
export type ReturnHandoverInput = z.infer<typeof returnHandoverSchema>;

export interface HandoverPhotoDTO { label: string; url: string }

/** An uploaded condition video. Once it is past its 10 days, `available` is false and only the dates are left. */
export interface ConditionVideoFileDTO { uploadedAt: string; deletesAt: string; sizeBytes: number; available: boolean }
/** Staff only: short-lived links to watch and to download the video. */
export interface ConditionVideoLinks { watchUrl: string; downloadUrl: string; expiresInSeconds: number }

export interface ConditionVideoDTO {
  status: VideoStatus;
  /** Re-send reason, or "Recorded by staff". */
  note: string | null;
  confirmedAt: string | null;
  confirmedBy: string | null;
  updatedAt: string | null;
  /** Null when the video came on WhatsApp or was recorded by staff. */
  file: ConditionVideoFileDTO | null;
}

export interface HandoverDTO {
  type: 'PICKUP' | 'RETURN';
  at: string;
  odometerKm: number;
  fuelLevel: number | null;
  /** Helmets issued (pickup) or returned (return). */
  helmets: number | null;
  papers: VehiclePaper[];
  papersReturned: boolean | null;
  photos: HandoverPhotoDTO[];
  damageNotes: string | null;
  signedAt: string | null;
  signedMethod: SignMethod | null;
  signedOn: SignedOn | null;
  charges: ReturnCharges | null;
  /** @deprecated app 1.1.0 reads it at return. */
  checklist: { helmetsReturned: boolean; documentsReturned: boolean } | null;
}

export const reviewSchema = z.object({
  rating: z.number().int().min(1).max(5),
  tags: z.array(z.string().max(40)).max(8).default([]),
  comment: z.string().trim().max(1000).optional(),
  /** May the website show the first name, stars and note? App 1.1.0 leaves it out (= no). */
  publicOk: z.boolean().optional(),
});
export type ReviewInput = z.infer<typeof reviewSchema>;

export interface ReviewDTO { rating: number; tags: string[]; comment: string | null; publicOk: boolean; createdAt: string }

/** Back office: every review, newest first. `featured` = shown on the website. */
export interface AdminReviewDTO {
  id: string; rating: number; tags: string[]; comment: string | null; publicOk: boolean; featured: boolean; createdAt: string;
  rider: { name: string | null; phone: string }; booking: { id: string; code: string; model: string | null; endAt: string };
}
export const featureReviewSchema = z.object({ featured: z.boolean() });

/** Website testimonials: first name and last initial only. */
export interface TestimonialDTO { name: string; rating: number; comment: string | null; model: string | null; month: string }
export const REVIEW_TAGS = ['Bike condition', 'Quick pickup', 'Friendly staff', 'Good value', 'Easy return'] as const;
