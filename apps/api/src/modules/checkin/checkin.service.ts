import type { Transaction } from 'sequelize';
import type { CheckinDTO, CheckinInput, CheckinMissing, RiderProfileDTO, RiderProfileInput } from '@valleyride/shared';
import { Booking, BookingCheckin, CustomerDocument, Handover, RiderProfile, sequelize, User } from '../../db';
import { AppError } from '../../utils/AppError';
import { audit, type Actor } from '../../utils/audit';

const toProfileDTO = (p: RiderProfile | null): RiderProfileDTO => ({
  fatherName: p?.fatherName ?? null, whatsappPhone: p?.whatsappPhone ?? null, permanentAddress: p?.permanentAddress ?? null,
  emergencyContact: p?.emergencyName && p.emergencyPhone && p.emergencyRelationship
    ? { name: p.emergencyName, phone: p.emergencyPhone, relationship: p.emergencyRelationship as never } : null,
});

export const toCheckinInput = (c: BookingCheckin): CheckinInput => ({
  fullName: c.fullName, fatherName: c.fatherName ?? undefined, whatsappPhone: c.whatsappPhone, permanentAddress: c.permanentAddress,
  emergencyContact: c.emergencyContact, arrivingFrom: c.arrivingFrom, destination: c.destination,
  stay: c.stayType === 'DORM_HUB' ? { type: 'DORM_HUB', roomNo: c.dormRoomNo! } : { type: 'OTHER', name: c.stayName! },
});

/** What is still missing before the bike can be handed over: the slip's details, a driving licence, an ID proof. */
/** The licence and an ID proof are both approved by staff: needed before the bike is handed over. */
export async function documentsApproved(userId: string, t?: Transaction) {
  const docs = await CustomerDocument.findAll({ where: { userId, status: 'VERIFIED' }, attributes: ['type'], transaction: t });
  return docs.some((d) => d.type === 'DL') && docs.some((d) => d.type !== 'DL');
}

export async function checkinMissing(bookingId: string, userId: string, t?: Transaction): Promise<CheckinMissing[]> {
  const [checkin, docs] = await Promise.all([
    BookingCheckin.findByPk(bookingId, { attributes: ['bookingId'], transaction: t }),
    CustomerDocument.findAll({ where: { userId }, attributes: ['type', 'status'], transaction: t }),
  ]);
  const usable = docs.filter((d) => d.status !== 'REJECTED');
  return [
    ...(checkin ? [] : ['DETAILS' as const]),
    ...(usable.some((d) => d.type === 'DL') ? [] : ['DL' as const]),
    ...(usable.some((d) => d.type !== 'DL') ? [] : ['ID' as const]),
  ];
}

async function bookingFor(id: string, userId?: string) {
  const booking = await Booking.findOne({ where: userId ? { id, userId } : { id } });
  if (!booking) throw new AppError(404, 'NOT_FOUND', 'Booking not found');
  return booking;
}

export const checkinService = {
  async profile(userId: string) {
    return toProfileDTO(await RiderProfile.findByPk(userId));
  },

  async saveProfile(userId: string, input: RiderProfileInput, t?: Transaction) {
    const e = input.emergencyContact;
    await RiderProfile.upsert({
      userId, fatherName: input.fatherName ?? null, whatsappPhone: input.whatsappPhone ?? null,
      permanentAddress: input.permanentAddress ?? null,
      emergencyName: e?.name ?? null, emergencyPhone: e?.phone ?? null, emergencyRelationship: e?.relationship ?? null,
    }, { transaction: t });
    return this.profile(userId);
  },

  /** The booking's check-in, or a prefill from the rider's profile and account when there is none yet. */
  async forBooking(bookingId: string, userId?: string): Promise<CheckinDTO> {
    const booking = await bookingFor(bookingId, userId);
    const [checkin, user, profile, missing, approved] = await Promise.all([
      BookingCheckin.findByPk(bookingId), User.findByPk(booking.userId), RiderProfile.findByPk(booking.userId),
      checkinMissing(bookingId, booking.userId), documentsApproved(booking.userId),
    ]);
    const p = toProfileDTO(profile);
    return {
      details: checkin ? { ...toCheckinInput(checkin), completedVia: checkin.completedVia, completedAt: checkin.updatedAt.toISOString() } : null,
      prefill: {
        fullName: user?.fullName ?? undefined, fatherName: p.fatherName ?? undefined,
        whatsappPhone: p.whatsappPhone ?? user?.phone, permanentAddress: p.permanentAddress ?? undefined,
        emergencyContact: p.emergencyContact ?? undefined,
      },
      missing,
      documentsApproved: approved,
    };
  },

  /**
   * Rider (from their account) or staff (at the desk, with the rider) save the slip's customer section. Allowed until
   * the rider signs. The person-level facts also go to the rider's profile for the next rental.
   */
  async save(bookingId: string, input: CheckinInput, actor: Actor & { via: 'RIDER' | 'STAFF' }) {
    const booking = await bookingFor(bookingId, actor.via === 'RIDER' ? actor.id : undefined);
    await sequelize.transaction(async (t) => {
      const locked = await Booking.findByPk(booking.id, { lock: t.LOCK.UPDATE, transaction: t });
      // From the hold on the website (details before paying) until the rider signs at pickup.
      const held = locked!.status === 'PENDING_PAYMENT' && !!locked!.holdExpiresAt && locked!.holdExpiresAt > new Date();
      if (!held && locked!.status !== 'CONFIRMED') throw new AppError(409, 'INVALID_TRANSITION', 'This booking can no longer be changed. Please search again.');
      if (held) {
        // The website asks for these details inside the 15-minute hold. Saving them buys up to 10 more minutes to pay,
        // never past 30 minutes from the hold, so a bike can't be kept by saving again and again.
        const cap = new Date((locked!.get('createdAt') as Date).getTime() + 30 * 60_000);
        const want = new Date(Date.now() + 10 * 60_000);
        const next = want < cap ? want : cap;
        if (next > locked!.holdExpiresAt!) await locked!.update({ holdExpiresAt: next }, { transaction: t });
      }
      const signed = await Handover.findOne({ where: { bookingId, type: 'PICKUP' }, attributes: ['signedAt'], transaction: t });
      if (signed?.signedAt) throw new AppError(409, 'ALREADY_SIGNED', 'The rental slip is already signed.');
      await BookingCheckin.upsert({
        bookingId, fullName: input.fullName, fatherName: input.fatherName ?? null, whatsappPhone: input.whatsappPhone,
        permanentAddress: input.permanentAddress, arrivingFrom: input.arrivingFrom, destination: input.destination,
        stayType: input.stay.type, dormRoomNo: input.stay.type === 'DORM_HUB' ? input.stay.roomNo : null,
        stayName: input.stay.type === 'OTHER' ? input.stay.name : null,
        emergencyContact: input.emergencyContact, completedVia: actor.via, completedBy: actor.id,
      }, { transaction: t });
      await this.saveProfile(booking.userId, {
        fatherName: input.fatherName, whatsappPhone: input.whatsappPhone, permanentAddress: input.permanentAddress, emergencyContact: input.emergencyContact,
      }, t);
      const user = await User.findByPk(booking.userId, { transaction: t });
      if (user && !user.fullName) await user.update({ fullName: input.fullName }, { transaction: t });
      if (actor.via === 'STAFF') await audit(actor, { action: 'checkin.staff', entity: 'booking', entityId: bookingId, diff: { fields: Object.keys(input) } }, t);
    });
    return this.forBooking(bookingId);
  },
};
