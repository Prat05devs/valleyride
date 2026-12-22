import type { ModelAvailability, ModelDemandDTO } from '@valleyride/shared';
import { QueryTypes } from 'sequelize';
import { Location, sequelize, VehicleModel } from '../../db';
import { AppError } from '../../utils/AppError';
import { cached } from '../../utils/cache';

/**
 * Units per model by status. Only models with a unit in service are bookable. Models whose units are all in
 * maintenance are still shown on the website, marked "in maintenance" (owner, 22 December 2026); models with no unit
 * in service or maintenance (retired, or never arrived) are not listed.
 */
async function unitCounts() {
  const rows = await sequelize.query<{ id: string; active: number; maint: number }>(
    `SELECT vehicle_model_id AS id, COUNT(*) FILTER (WHERE status = 'ACTIVE')::int AS active, COUNT(*) FILTER (WHERE status = 'MAINT')::int AS maint
     FROM vehicles GROUP BY vehicle_model_id`, { type: QueryTypes.SELECT });
  return new Map(rows.map((r) => [r.id, r]));
}

function withUnits(m: VehicleModel, counts: Awaited<ReturnType<typeof unitCounts>>) {
  const c = counts.get(m.id);
  const units = c?.active ?? 0, inMaintenance = c?.maint ?? 0;
  const availability: ModelAvailability = units > 0 ? 'AVAILABLE' : inMaintenance > 0 ? 'MAINTENANCE' : 'RETIRED';
  return { ...m.toDTO(), units, inMaintenance, availability };
}

export const fleetService = {
  /**
   * GET /fleet/demand: real counts for "only N left" and "on rent now" hints. Units are active bikes; on a ride and
   * going out in the next 24 h come from bookings (paid or held). Cached for a minute.
   */
  demand(): Promise<ModelDemandDTO[]> {
    return cached('fleet:demand', 60, async () => {
      const rows = await sequelize.query<{ id: string; units: number; on_ride: number; next24: number }>(`
        SELECT m.id,
          (SELECT COUNT(*) FROM vehicles v WHERE v.vehicle_model_id = m.id AND v.status = 'ACTIVE')::int AS units,
          (SELECT COUNT(*) FROM bookings b WHERE b.vehicle_model_id = m.id AND b.status = 'ONGOING')::int AS on_ride,
          (SELECT COUNT(*) FROM bookings b WHERE b.vehicle_model_id = m.id AND b.start_at BETWEEN now() AND now() + interval '24 hours'
             AND (b.status = 'CONFIRMED' OR (b.status = 'PENDING_PAYMENT' AND b.hold_expires_at > now())))::int AS next24
        FROM vehicle_models m`, { type: QueryTypes.SELECT });
      return rows.filter((r) => r.units > 0).map((r) => ({ vehicleModelId: r.id, units: r.units, onRideNow: r.on_ride, goingOutNext24h: r.next24 }));
    });
  },

  locations() {
    return cached('fleet:locations', 600, async () => {
      const rows = await Location.findAll({ where: { isActive: true }, order: [['city', 'ASC'], ['name', 'ASC']] });
      return rows.map((l) => l.toDTO());
    });
  },

  /**
   * Bookable models (the app's list). `maintenance`: also models whose bikes are all in maintenance (the website, which
   * marks them). `all`: every model, for the back office and for pages about a rider's own booking.
   */
  models(all = false, maintenance = false) {
    return cached(all ? 'fleet:models:all' : maintenance ? 'fleet:models:maint' : 'fleet:models', 300, async () => {
      const [rows, counts] = await Promise.all([VehicleModel.findAll({ order: [['priceDayPaise', 'ASC']] }), unitCounts()]);
      return rows.map((m) => withUnits(m, counts))
        .filter((m) => all || m.availability === 'AVAILABLE' || (maintenance && m.availability === 'MAINTENANCE'));
    });
  },

  /**
   * A model with its availability, so its page can say "in maintenance" or "retired" instead of vanishing. A model
   * that never had a bike (just added in the admin) is not public yet: 404.
   */
  async modelBySlug(slug: string) {
    const m = await VehicleModel.findOne({ where: { slug } });
    const counts = m ? await unitCounts() : null;
    if (!m || !counts!.has(m.id)) throw new AppError(404, 'NOT_FOUND', 'Vehicle model not found');
    return withUnits(m, counts!);
  },
};
