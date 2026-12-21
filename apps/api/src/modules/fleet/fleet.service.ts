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
