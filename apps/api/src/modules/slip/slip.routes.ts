import { Router, type Request, type Response } from 'express';
import { z } from 'zod';
import { uuid } from '@valleyride/shared';
import { authenticate } from '../../middleware/auth';
import { slipVerifyLimiter } from '../../middleware/rateLimit';
import { validate } from '../../middleware/validate';
import { rentalSlipPdf } from './rental-slip-pdf';
import { SLIP_STAGES } from './seal';
import { slipService } from './slip.service';

/** The rental slip PDF (from payment on) and the public check behind its QR code. */
export const slipRouter = Router();
const isStaff = (req: Request) => req.user!.role === 'staff' || req.user!.role === 'admin';

slipRouter.get('/bookings/:id/slip.pdf', authenticate, validate({ params: z.object({ id: uuid }) }), async (req: Request, res: Response) => {
  const slip = await slipService.build(String(req.params.id), isStaff(req) ? undefined : req.user!.id);
  res.type('application/pdf').set({ 'Content-Disposition': `attachment; filename="Valley-Ride-slip-${slip.code}.pdf"`, 'Cache-Control': 'private, no-store' })
    .send(await rentalSlipPdf(slip));
});

slipRouter.get('/slips/:code/verify', slipVerifyLimiter,
  validate({ params: z.object({ code: z.string().regex(/^VR-[A-Z0-9]{4,8}$/) }), query: z.object({ st: z.enum(SLIP_STAGES), s: z.string().min(40).max(120) }) }),
  async (req: Request, res: Response) => {
    const { st, s } = req.query as unknown as { st: (typeof SLIP_STAGES)[number]; s: string };
    res.set('Cache-Control', 'no-store').json({ data: await slipService.verify(String(req.params.code), st, s) });
  });
