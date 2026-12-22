import type { Request, Response } from 'express';
import { fleetService } from './fleet.service';

export async function locations(_req: Request, res: Response) {
  res.json({ data: await fleetService.locations() });
}
export async function models(req: Request, res: Response) {
  res.json({ data: await fleetService.models(req.query.all === '1', req.query.include === 'maintenance') });
}
export async function modelBySlug(req: Request, res: Response) {
  res.json({ data: await fleetService.modelBySlug(String(req.params.slug)) });
}
export async function demand(_req: Request, res: Response) {
  res.set('Cache-Control', 'public, max-age=60');
  res.json({ data: await fleetService.demand() });
}
