import { z } from 'zod';
import { CUSTOMER_DOCUMENT_TYPES, type CustomerDocumentType, type VerificationStatus } from '../constants';

export const UPLOAD_CONTENT_TYPES = ['image/jpeg', 'image/png', 'image/heic', 'application/pdf'] as const;
export const MAX_UPLOAD_BYTES = 10 * 1024 * 1024;

export const presignUploadSchema = z.object({
  type: z.enum(CUSTOMER_DOCUMENT_TYPES),
  contentType: z.enum(UPLOAD_CONTENT_TYPES),
});
export type PresignUploadInput = z.infer<typeof presignUploadSchema>;

const D = [[0,1,2,3,4,5,6,7,8,9],[1,2,3,4,0,6,7,8,9,5],[2,3,4,0,1,7,8,9,5,6],[3,4,0,1,2,8,9,5,6,7],[4,0,1,2,3,9,5,6,7,8],[5,9,8,7,6,0,4,3,2,1],[6,5,9,8,7,1,0,4,3,2],[7,6,5,9,8,2,1,0,4,3],[8,7,6,5,9,3,2,1,0,4],[9,8,7,6,5,4,3,2,1,0]];
const P = [[0,1,2,3,4,5,6,7,8,9],[1,5,7,6,2,8,3,0,9,4],[5,8,0,3,7,9,6,1,4,2],[8,9,1,6,0,4,3,5,2,7],[9,4,5,3,1,2,6,8,7,0],[4,2,8,6,5,7,3,9,0,1],[2,7,9,3,8,0,6,4,1,5],[7,0,4,6,9,1,3,2,5,8]];

/** UIDAI's check: 12 digits, not starting with 0 or 1, Verhoeff check digit last. */
export function isValidAadhaar(n: string) {
  if (!/^[2-9]\d{11}$/.test(n)) return false;
  let c = 0;
  [...n].reverse().forEach((ch, i) => { c = D[c]![P[i % 8]![Number(ch)]!]!; });
  return c === 0;
}

/**
 * Driving licence and passport numbers are kept in full (needed for police and RTO challans). Aadhaar is checked,
 * then only its last 4 digits are kept: the full number never reaches the database or the logs (R4).
 */
export const submitDocumentSchema = z.object({
  type: z.enum(CUSTOMER_DOCUMENT_TYPES),
  /** Required for a licence or passport. For Aadhaar the photo is enough (owner, 21 December 2026). */
  number: z.string().trim().max(32).transform((s) => s.replace(/[\s-]/g, '').toUpperCase()).optional(),
  fileKey: z.string().min(1).max(300),
}).superRefine((v, ctx) => {
  if (v.type !== 'AADHAAR' && (v.number ?? '').length < 4) ctx.addIssue({ code: 'custom', path: ['number'], message: 'Type the number on the document' });
  if (v.type === 'AADHAAR' && v.number && !isValidAadhaar(v.number)) ctx.addIssue({ code: 'custom', path: ['number'], message: 'Check your Aadhaar number: it has 12 digits' });
}).transform((v) => (v.type === 'AADHAAR' ? { ...v, number: v.number ? v.number.slice(-4) : undefined } : v));
export type SubmitDocumentInput = z.infer<typeof submitDocumentSchema>;

export const reviewDocumentSchema = z.object({
  status: z.enum(['VERIFIED', 'REJECTED']),
  note: z.string().trim().max(300).optional(),
});
export type ReviewDocumentInput = z.infer<typeof reviewDocumentSchema>;

export interface PresignedUpload { uploadUrl: string; fileKey: string; headers: Record<string, string>; expiresInSeconds: number }

export interface CustomerDocumentDTO {
  id: string;
  type: CustomerDocumentType;
  /** Empty for an Aadhaar uploaded without its number. */
  numberMasked: string;
  /** Driving licence and passport only; never Aadhaar. */
  number: string | null;
  status: VerificationStatus;
  verifiedAt: string | null;
  createdAt: string;
  /** GET /kyc/documents only: the staff reason when a document is rejected. */
  note?: string | null;
}

export const DOCUMENT_LABEL: Record<CustomerDocumentType, string> = { DL: 'Driving licence', AADHAAR: 'Aadhaar', PASSPORT: 'Passport' };
