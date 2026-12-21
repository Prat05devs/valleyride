import type { Request, Response } from 'express';
import type { HandoverType } from '@valleyride/shared';
import { z } from 'zod';
import { invoiceFor } from '../booking/booking.invoice';
import { invoicePdf } from '../booking/invoice-pdf';
import { newFileKey, originOf, presignPut } from '../storage/storage';
import { conditionVideoService } from './condition-video.service';
import { handoverService } from './handover.service';
import { reviewService } from './review.service';

const id = (req: Request) => String(req.params.id);
const isStaff = (req: Request) => req.user!.role === 'staff' || req.user!.role === 'admin';
const userAgent = (req: Request) => req.get('user-agent') ?? null;

export async function presignPhoto(req: Request, res: Response) {
  const { contentType } = req.body as { contentType: string };
  res.json({ data: await presignPut(newFileKey(`handovers/${id(req)}`, contentType), contentType, originOf(req)) });
}
export async function recordPickup(req: Request, res: Response) {
  await handoverService.recordPickup(req.user!.id, id(req), req.body, req.ip ?? null);
  res.status(201).json({ data: await handoverService.forBooking(id(req), originOf(req)) });
}
export async function conditionVideo(req: Request, res: Response) {
  await conditionVideoService.answer(req.user!.id, id(req), req.body, req.ip ?? null);
  res.json({ data: await handoverService.forBooking(id(req), originOf(req)) });
}
const videoType = (req: Request) => String(req.params.type).toUpperCase() as HandoverType;
/** The body is the raw video, streamed to storage. Riders upload for their own booking, staff for any. */
export async function uploadVideo(req: Request, res: Response) {
  const owner = isStaff(req) ? undefined : req.user!.id;
  await conditionVideoService.upload({ id: req.user!.id, ip: req.ip ?? null }, owner, id(req), videoType(req), {
    body: req, contentType: (req.get('content-type') ?? '').split(';')[0]!.trim().toLowerCase(), length: Number(req.get('content-length')),
  });
  res.status(201).json({ data: await handoverService.forBooking(id(req), originOf(req), owner) });
}
export async function videoLinks(req: Request, res: Response) {
  res.json({ data: await conditionVideoService.links(id(req), videoType(req), originOf(req)) });
}
export async function recordReturn(req: Request, res: Response) {
  const { booking, charges } = await handoverService.recordReturn(req.user!.id, id(req), req.body, req.ip ?? null);
  res.status(201).json({ data: { booking: booking.toDTO(), charges } });
}
export async function show(req: Request, res: Response) {
  res.json({ data: await handoverService.forBooking(id(req), originOf(req), isStaff(req) ? undefined : req.user!.id) });
}
export async function reportMark(req: Request, res: Response) {
  await handoverService.reportMark(req.user!.id, id(req), req.body.note);
  res.json({ data: await handoverService.forBooking(id(req), originOf(req), req.user!.id) });
}
export async function startRide(req: Request, res: Response) {
  const booking = await handoverService.startRide(req.user!.id, id(req), req.body, { ip: req.ip ?? null, userAgent: userAgent(req), on: 'RIDER_DEVICE' });
  res.json({ data: booking.toDTO() });
}
export async function deskSign(req: Request, res: Response) {
  const booking = await handoverService.deskSign(req.user!.id, id(req), req.body.password, req.ip ?? null, userAgent(req));
  res.json({ data: booking.toDTO() });
}
export async function invoice(req: Request, res: Response) {
  res.json({ data: await invoiceFor(isStaff(req) ? null : req.user!.id, id(req)) });
}

export async function getReview(req: Request, res: Response) {
  res.json({ data: await reviewService.get(req.user!.id, id(req)) });
}
export async function putReview(req: Request, res: Response) {
  res.json({ data: await reviewService.put(req.user!.id, id(req), req.body) });
}
export async function myReviews(req: Request, res: Response) {
  res.json({ data: await reviewService.mine(req.user!.id) });
}
export async function listReviews(req: Request, res: Response) {
  const rating = Number(req.query.rating);
  res.json({ data: await reviewService.list({ rating: Number.isInteger(rating) && rating >= 1 && rating <= 5 ? rating : undefined }) });
}
export async function featureReview(req: Request, res: Response) {
  res.json({ data: await reviewService.feature({ id: req.user!.id, ip: req.ip ?? null }, id(req), req.body.featured) });
}
export async function testimonials(_req: Request, res: Response) {
  res.set('Cache-Control', 'public, max-age=300');
  res.json({ data: await reviewService.featured() });
}

export const photoPresignSchema = z.object({ contentType: z.enum(['image/jpeg', 'image/png', 'image/heic']) });

/** App 1.1.0: a short link to the signed slip (the website downloads /slip.pdf instead). */
export async function agreement(req: Request, res: Response) {
  res.json({ data: { url: await handoverService.signedSlipLink(id(req), originOf(req), isStaff(req) ? undefined : req.user!.id), expiresInSeconds: 300 } });
}
export async function invoicePdfDownload(req: Request, res: Response) {
  const inv = await invoiceFor(isStaff(req) ? null : req.user!.id, id(req));
  res.type('application/pdf').set('Content-Disposition', `attachment; filename="${inv.number}.pdf"`).send(await invoicePdf(inv));
}
