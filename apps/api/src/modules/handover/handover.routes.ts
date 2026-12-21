import { Router } from 'express';
import { z } from 'zod';
import {
  conditionVideoSchema, deskSignSchema, featureReviewSchema, pickupHandoverSchema, reportMarkSchema, returnHandoverSchema, reviewSchema, startRideSchema, uuid,
} from '@valleyride/shared';
import { authenticate, authorize } from '../../middleware/auth';
import { validate } from '../../middleware/validate';
import { requireIdempotencyKey } from '../../middleware/idempotency';
import { signLimiter, videoUploadLimiter } from '../../middleware/rateLimit';
import * as ctrl from './handover.controller';

/** Pickup and return at the desk, the condition video, signing the rental slip, invoices and reviews. */
export const handoverRouter = Router();
const idParams = z.object({ id: uuid });
const videoParams = z.object({ id: uuid, type: z.enum(['pickup', 'return']) });

handoverRouter.post('/admin/bookings/:id/photos/presign', authenticate, authorize('staff'), validate({ params: idParams, body: ctrl.photoPresignSchema }), ctrl.presignPhoto);
handoverRouter.post('/admin/bookings/:id/handover', authenticate, authorize('staff'), validate({ params: idParams, body: pickupHandoverSchema }), ctrl.recordPickup);
handoverRouter.post('/admin/bookings/:id/condition-video', authenticate, authorize('staff'), validate({ params: idParams, body: conditionVideoSchema }), ctrl.conditionVideo);
handoverRouter.get('/admin/bookings/:id/condition-video/:type', authenticate, authorize('staff'), validate({ params: videoParams }), ctrl.videoLinks);
handoverRouter.post('/admin/bookings/:id/sign', authenticate, authorize('staff'), signLimiter, validate({ params: idParams, body: deskSignSchema }), ctrl.deskSign);
handoverRouter.post('/admin/bookings/:id/return', authenticate, authorize('staff'), requireIdempotencyKey, validate({ params: idParams, body: returnHandoverSchema }), ctrl.recordReturn);

handoverRouter.get('/bookings/:id/handover', authenticate, validate({ params: idParams }), ctrl.show);
handoverRouter.put('/bookings/:id/condition-video/:type', authenticate, authorize('customer', 'staff'), validate({ params: videoParams }), videoUploadLimiter, ctrl.uploadVideo);
handoverRouter.post('/bookings/:id/handover/report', authenticate, authorize('customer', 'admin'), validate({ params: idParams, body: reportMarkSchema }), ctrl.reportMark);
handoverRouter.post('/bookings/:id/start', authenticate, authorize('customer', 'admin'), signLimiter, validate({ params: idParams, body: startRideSchema }), ctrl.startRide);
handoverRouter.get('/bookings/:id/invoice', authenticate, validate({ params: idParams }), ctrl.invoice);
handoverRouter.get('/bookings/:id/invoice.pdf', authenticate, validate({ params: idParams }), ctrl.invoicePdfDownload);
handoverRouter.get('/bookings/:id/agreement', authenticate, validate({ params: idParams }), ctrl.agreement);
handoverRouter.get('/bookings/:id/review', authenticate, validate({ params: idParams }), ctrl.getReview);
handoverRouter.put('/bookings/:id/review', authenticate, authorize('customer', 'admin'), validate({ params: idParams, body: reviewSchema }), ctrl.putReview);
handoverRouter.get('/me/reviews', authenticate, ctrl.myReviews);
handoverRouter.get('/admin/reviews', authenticate, authorize('staff'), ctrl.listReviews);
handoverRouter.patch('/admin/reviews/:id', authenticate, authorize('admin'), validate({ params: idParams, body: featureReviewSchema }), ctrl.featureReview);
handoverRouter.get('/reviews', ctrl.testimonials);
