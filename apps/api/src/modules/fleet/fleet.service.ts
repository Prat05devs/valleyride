import type { ModelDemandDTO } from '@valleyride/shared';
import { QueryTypes } from 'sequelize';
import { Location, sequelize, VehicleModel } from '../../db';
import { AppError } from '../../utils/AppError';
import { cached } from '../../utils/cache';

/**
 * Bookable units (status Active) per model, shown as "In the fleet". A model with none is not on the website or in
 * the app: it has not arrived, or every unit is in maintenance or retired (owner, 21 December 2026).
 */
async function unitCounts() {
  const rows = await sequelize.query<{ id: string; n: number }>(
    `SELECT vehicle_model_id AS id, COUNT(*)::int AS n FROM vehicles WHERE status = 'ACTIVE' GROUP BY vehicle_model_id`, { type: QueryTypes.SELECT });
  return new Map(rows.map((r) => [r.id, r.n]));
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

  /** `all`: every model, for the back office and for pages about a rider's own booking. */
  models(all = false) {
    return cached(all ? 'fleet:models:all' : 'fleet:models', 300, async () => {
      const [rows, units] = await Promise.all([VehicleModel.findAll({ order: [['priceDayPaise', 'ASC']] }), unitCounts()]);
      return rows.map((m) => ({ ...m.toDTO(), units: units.get(m.id) ?? 0 })).filter((m) => all || m.units > 0);
    });
  },

  async modelBySlug(slug: string) {
    const m = await VehicleModel.findOne({ where: { slug } });
    const units = m ? (await unitCounts()).get(m.id) ?? 0 : 0;
    if (!m || !units) throw new AppError(404, 'NOT_FOUND', 'Vehicle model not found');
    return { ...m.toDTO(), units };
  },
};
