import { Router, type Request, type Response } from 'express';
import { z } from 'zod';
import { addTeamMemberSchema, uuid } from '@valleyride/shared';
import { authenticate, authorize } from '../../middleware/auth';
import { validate } from '../../middleware/validate';
import { teamService } from './team.service';

/** Admin only: the staff and admins who can open the back office. */
export const teamRouter = Router();
const admin = [authenticate, authorize('admin')];
const actor = (req: Request) => ({ id: req.user!.id, ip: req.ip ?? null });

teamRouter.get('/admin/team', ...admin, async (_req: Request, res: Response) => { res.json({ data: await teamService.list() }); });
teamRouter.post('/admin/team', ...admin, validate({ body: addTeamMemberSchema }), async (req: Request, res: Response) => {
  res.status(201).json({ data: await teamService.add(actor(req), req.body) });
});
teamRouter.delete('/admin/team/:id', ...admin, validate({ params: z.object({ id: uuid }) }), async (req: Request, res: Response) => {
  await teamService.remove(actor(req), String(req.params.id));
  res.status(204).end();
});
