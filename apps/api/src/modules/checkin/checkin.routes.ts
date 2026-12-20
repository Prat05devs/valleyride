import { Router, type Request, type Response } from 'express';
import { z } from 'zod';
import { checkinSchema, riderProfileSchema, uuid } from '@valleyride/shared';
import { authenticate, authorize } from '../../middleware/auth';
import { validate } from '../../middleware/validate';
import { checkinService } from './checkin.service';

/** Web check-in after payment: the slip's customer section (docs/RENTAL-SLIP-PICKUP-DESIGN.md §5). */
export const checkinRouter = Router();
const idParams = z.object({ id: uuid });
const id = (req: Request) => String(req.params.id);
const isStaff = (req: Request) => req.user!.role === 'staff' || req.user!.role === 'admin';

checkinRouter.get('/me/rider-profile', authenticate, async (req: Request, res: Response) => {
  res.json({ data: await checkinService.profile(req.user!.id) });
});
checkinRouter.put('/me/rider-profile', authenticate, validate({ body: riderProfileSchema }), async (req: Request, res: Response) => {
  res.json({ data: await checkinService.saveProfile(req.user!.id, req.body) });
});

checkinRouter.get('/bookings/:id/checkin', authenticate, validate({ params: idParams }), async (req: Request, res: Response) => {
  res.json({ data: await checkinService.forBooking(id(req), isStaff(req) ? undefined : req.user!.id) });
});
checkinRouter.put('/bookings/:id/checkin', authenticate, authorize('customer', 'admin'), validate({ params: idParams, body: checkinSchema }), async (req: Request, res: Response) => {
  res.json({ data: await checkinService.save(id(req), req.body, { id: req.user!.id, ip: req.ip ?? null, via: 'RIDER' }) });
});
checkinRouter.put('/admin/bookings/:id/checkin', authenticate, authorize('staff'), validate({ params: idParams, body: checkinSchema }), async (req: Request, res: Response) => {
  res.json({ data: await checkinService.save(id(req), req.body, { id: req.user!.id, ip: req.ip ?? null, via: 'STAFF' }) });
});
