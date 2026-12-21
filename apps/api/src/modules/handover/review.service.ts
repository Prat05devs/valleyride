import type { AdminReviewDTO, ReviewDTO, ReviewInput, TestimonialDTO } from '@valleyride/shared';
import { Op } from 'sequelize';
import { Booking, Review, User, VehicleModel } from '../../db';
import { AppError } from '../../utils/AppError';
import { audit, type Actor } from '../../utils/audit';
import { cached, invalidate } from '../../utils/cache';

const toDTO = (r: Review): ReviewDTO => ({ rating: r.rating, tags: r.tags, comment: r.comment, publicOk: r.publicOk, createdAt: r.createdAt.toISOString() });

/** "Asha Negi" → "Asha N." — the website never shows a full name or a phone number. */
export const publicName = (full: string | null) => {
  const parts = (full ?? '').trim().split(/\s+/).filter(Boolean);
  if (!parts.length) return 'A Valley Ride rider';
  return parts.length > 1 ? `${parts[0]} ${parts[parts.length - 1]![0]!.toUpperCase()}.` : parts[0]!;
};

type Joined = Review & { user?: User; booking?: Booking & { model?: VehicleModel } };

/**
 * One review per booking, after the bike is returned: stars required, note and tags optional. Staff pick reviews
 * the rider allowed to be public as website testimonials (owner, 21 December 2026).
 */
export const reviewService = {
  async get(userId: string, bookingId: string) {
    const r = await Review.findOne({ where: { bookingId, userId } });
    return r ? toDTO(r) : null;
  },

  /** My bookings shows "Rate your ride" only on rides not rated yet. */
  async mine(userId: string) {
    return (await Review.findAll({ where: { userId }, attributes: ['bookingId', 'rating'] })).map((r) => ({ bookingId: r.bookingId, rating: r.rating }));
  },

  async put(userId: string, bookingId: string, input: ReviewInput) {
    const booking = await Booking.findOne({ where: { id: bookingId, userId } });
    if (!booking) throw new AppError(404, 'NOT_FOUND', 'Booking not found');
    if (!['COMPLETED', 'DEPOSIT_SETTLED'].includes(booking.status)) throw new AppError(409, 'NOT_RETURNED', 'You can review a ride after returning the bike.');
    const publicOk = input.publicOk ?? false;
    const existing = await Review.findOne({ where: { bookingId } });
    // An edited review leaves the website until staff look at it again; withdrawn consent takes it off at once.
    const changed = !!existing && (existing.rating !== input.rating || (existing.comment ?? null) !== (input.comment ?? null) || !publicOk);
    const [r] = await Review.upsert({
      bookingId, userId, rating: input.rating, tags: input.tags, comment: input.comment ?? null, publicOk,
      featuredAt: existing && !changed ? existing.featuredAt : null,
    }, { conflictFields: ['booking_id'] as never });
    if (existing?.featuredAt && changed) await invalidate('reviews:');
    return toDTO(r);
  },

  async list(o: { rating?: number } = {}): Promise<{ reviews: AdminReviewDTO[]; summary: { count: number; average: number | null; byStars: Record<number, number> } }> {
    const rows = await Review.findAll({
      where: o.rating ? { rating: o.rating } : {}, order: [['createdAt', 'DESC']], limit: 300,
      include: [
        { model: User, as: 'user', attributes: ['fullName', 'phone'] },
        { model: Booking, as: 'booking', attributes: ['id', 'code', 'endAt'], include: [{ model: VehicleModel, as: 'model', attributes: ['name'] }] },
      ],
    }) as Joined[];
    const all = await Review.findAll({ attributes: ['rating'] });
    const byStars: Record<number, number> = { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0 };
    for (const r of all) byStars[r.rating] = (byStars[r.rating] ?? 0) + 1;
    return {
      reviews: rows.map((r) => ({
        id: r.id, rating: r.rating, tags: r.tags, comment: r.comment, publicOk: r.publicOk, featured: !!r.featuredAt, createdAt: r.createdAt.toISOString(),
        rider: { name: r.user?.fullName ?? null, phone: r.user?.phone ?? '' },
        booking: { id: r.booking?.id ?? r.bookingId, code: r.booking?.code ?? '', model: r.booking?.model?.name ?? null, endAt: r.booking?.endAt.toISOString() ?? '' },
      })),
      summary: { count: all.length, average: all.length ? Math.round((all.reduce((s, r) => s + r.rating, 0) / all.length) * 10) / 10 : null, byStars },
    };
  },

  async feature(a: Actor, id: string, featured: boolean) {
    const r = await Review.findByPk(id);
    if (!r) throw new AppError(404, 'NOT_FOUND', 'Review not found');
    if (featured && !r.publicOk) throw new AppError(409, 'NO_CONSENT', 'The rider did not agree to show this review on the website.');
    await r.update({ featuredAt: featured ? new Date() : null });
    await audit(a, { action: featured ? 'review.feature' : 'review.unfeature', entity: 'review', entityId: id });
    await invalidate('reviews:');
    return { id, featured };
  },

  /** GET /reviews: the testimonials staff picked, newest pick first. */
  featured(): Promise<TestimonialDTO[]> {
    return cached('reviews:featured', 300, async () => {
      const rows = await Review.findAll({
        where: { featuredAt: { [Op.ne]: null }, publicOk: true }, order: [['featuredAt', 'DESC']], limit: 12,
        include: [
          { model: User, as: 'user', attributes: ['fullName'] },
          { model: Booking, as: 'booking', attributes: ['id'], include: [{ model: VehicleModel, as: 'model', attributes: ['name'] }] },
        ],
      }) as Joined[];
      return rows.map((r) => ({
        name: publicName(r.user?.fullName ?? null), rating: r.rating, comment: r.comment, model: r.booking?.model?.name ?? null,
        month: new Date(r.createdAt.getTime() + 5.5 * 3_600_000).toISOString().slice(0, 7),
      }));
    });
  },
};
