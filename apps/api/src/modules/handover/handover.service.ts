import type {
  ConditionVideoDTO, ConditionVideoInput, HandoverDTO, HandoverType, PickupHandoverInput, PickupReadiness, ReturnHandoverInput, SignedOn,
  StartRideInput,
} from '@valleyride/shared';
import { returnCharges, TERMS_VERSION } from '@valleyride/shared';
import { Booking, ConditionVideo, CustomerDocument, Handover, RiderProfile, sequelize, User, VehicleModel, Vehicle } from '../../db';
import { logger } from '../../utils/logger';
import { notifyUser } from '../notification/notify';
import { slipSignedMessage } from '../notification/templates';
import { AppError } from '../../utils/AppError';
import { audit } from '../../utils/audit';
import { assertTransition } from '../booking/booking.state';
import { paymentService, settleDepositIfRefunded } from '../payment/payment.service';
import { presignGet, putObject } from '../storage/storage';
import { verifyPassword } from '../auth/password';
import { checkinMissing } from '../checkin/checkin.service';
import { rentalSlipPdf } from '../slip/rental-slip-pdf';
import { slipService } from '../slip/slip.service';

async function toDTO(h: Handover, origin: string): Promise<HandoverDTO> {
  return {
    type: h.type, at: h.occurredAt.toISOString(), odometerKm: h.odometerKm, fuelLevel: h.fuelLevel,
    helmets: h.helmets, papers: h.papers ?? [], papersReturned: h.papersReturned ?? null,
    photos: await Promise.all((h.photos ?? []).map(async (p) => ({ label: p.label, url: await presignGet(p.key, origin) }))),
    damageNotes: h.damageNotes, signedAt: h.signedAt ? h.signedAt.toISOString() : null,
    signedMethod: h.signedMethod ?? null, signedOn: h.signedOn ?? null, charges: h.charges ?? null,
    checklist: h.type === 'RETURN' ? { helmetsReturned: !h.charges?.helmetsMissing, documentsReturned: h.papersReturned !== false } : null,
  };
}

async function videoDTO(v: ConditionVideo | undefined): Promise<ConditionVideoDTO> {
  if (!v) return { status: 'WAITING', note: null, confirmedAt: null, confirmedBy: null, updatedAt: null };
  const by = v.confirmedBy ? await User.findByPk(v.confirmedBy, { attributes: ['fullName'] }) : null;
  return {
    status: v.status, note: v.note, confirmedAt: v.confirmedAt ? v.confirmedAt.toISOString() : null,
    confirmedBy: by?.fullName?.split(/\s+/)[0] ?? (v.confirmedBy ? 'Staff' : null), updatedAt: v.updatedAt.toISOString(),
  };
}

async function bookingFor(id: string, userId?: string) {
  const booking = await Booking.findOne({ where: userId ? { id, userId } : { id } });
  if (!booking) throw new AppError(404, 'NOT_FOUND', 'Booking not found');
  return booking;
}

const slipKey = (bookingId: string, moment: 'signed' | 'returned') => `slips/${bookingId}/${moment}.pdf`;

/** Saves a frozen copy of the slip at a legal moment (signature, return). A rendering failure never undoes the action. */
async function freezeSlip(bookingId: string, handover: Handover, moment: 'signed' | 'returned') {
  try {
    const key = slipKey(bookingId, moment);
    await putObject(key, await rentalSlipPdf(await slipService.build(bookingId)), 'application/pdf');
    await handover.update({ slipFileKey: key });
  } catch (err) {
    logger.error({ err, bookingId, moment }, 'rental slip PDF failed; the record is saved');
  }
}

export interface SignContext { ip: string | null; userAgent: string | null; on: SignedOn }

export const handoverService = {
  /**
   * Staff record the bike at the desk: readings, helmets and papers handed over, existing marks. Needs the rider's
   * check-in. It can be redone until the rider signs; the rider's condition-video step opens once it is saved.
   */
  async recordPickup(staffId: string, bookingId: string, input: PickupHandoverInput, ip: string | null) {
    return sequelize.transaction(async (t) => {
      const booking = await Booking.findByPk(bookingId, { lock: t.LOCK.UPDATE, transaction: t });
      if (!booking) throw new AppError(404, 'NOT_FOUND', 'Booking not found');
      if (booking.status !== 'CONFIRMED') throw new AppError(409, 'INVALID_TRANSITION', 'Only confirmed bookings can be handed over.');
      if ((await checkinMissing(bookingId, booking.userId, t)).includes('DETAILS')) {
        throw new AppError(409, 'CHECKIN_INCOMPLETE', 'Complete the check-in first: the rider can do it on their phone, or fill it in with them here.');
      }
      const existing = await Handover.findOne({ where: { bookingId, type: 'PICKUP' }, transaction: t });
      if (existing?.signedAt) throw new AppError(409, 'ALREADY_SIGNED', 'The rider has already signed for this bike.');
      const values = {
        odometerKm: input.odometerKm, fuelLevel: input.fuelLevel ?? null, helmets: input.helmetsIssued, papers: input.papers,
        photos: input.photos, damageNotes: input.damageNotes ?? null, staffId, occurredAt: new Date(),
      };
      const h = existing ? await existing.update(values, { transaction: t })
        : await Handover.create({ bookingId, type: 'PICKUP', ...values }, { transaction: t });
      await audit({ id: staffId, ip }, { action: 'handover.pickup', entity: 'booking', entityId: bookingId, diff: { odometerKm: input.odometerKm, helmets: input.helmetsIssued, papers: input.papers, photos: input.photos.length } }, t);
      return h;
    });
  },

  async forBooking(bookingId: string, origin: string, userId?: string) {
    const booking = await bookingFor(bookingId, userId);
    const [vehicle, rows, videos, readiness] = await Promise.all([
      Vehicle.findByPk(booking.vehicleId, { attributes: ['registrationNo', 'colour'] }),
      Handover.findAll({ where: { bookingId } }),
      ConditionVideo.findAll({ where: { bookingId } }),
      this.readiness(booking),
    ]);
    const pickup = rows.find((h) => h.type === 'PICKUP');
    const ret = rows.find((h) => h.type === 'RETURN');
    return {
      registrationNo: vehicle?.registrationNo ?? null,
      colour: vehicle?.colour ?? null,
      pickup: pickup ? await toDTO(pickup, origin) : null,
      return: ret ? await toDTO(ret, origin) : null,
      video: { pickup: await videoDTO(videos.find((v) => v.type === 'PICKUP')), return: await videoDTO(videos.find((v) => v.type === 'RETURN')) },
      readiness,
      termsVersion: booking.termsVersion ?? TERMS_VERSION,
    };
  },

  /** Computed from the check-in, documents, staff record, video and signature. No new booking statuses (R7). */
  async readiness(booking: Booking): Promise<PickupReadiness> {
    const [missing, docs, pickup, video] = await Promise.all([
      checkinMissing(booking.id, booking.userId),
      CustomerDocument.findAll({ where: { userId: booking.userId }, attributes: ['type', 'status'] }),
      Handover.findOne({ where: { bookingId: booking.id, type: 'PICKUP' }, attributes: ['signedAt'] }),
      ConditionVideo.findOne({ where: { bookingId: booking.id, type: 'PICKUP' }, attributes: ['status'] }),
    ]);
    const verified = (pred: (t: string) => boolean) => docs.some((d) => pred(d.type) && d.status === 'VERIFIED');
    return {
      checkin: missing.includes('DETAILS') ? 'MISSING' : 'DONE',
      documents: missing.includes('DL') || missing.includes('ID') ? 'MISSING' : verified((t) => t === 'DL') && verified((t) => t !== 'DL') ? 'VERIFIED' : 'ON_FILE',
      handover: pickup ? 'RECORDED' : 'WAITING',
      video: video?.status ?? 'WAITING',
      signature: pickup?.signedAt ? 'SIGNED' : 'WAITING',
    };
  },

  /**
   * The desk's answer to the condition video the rider sent on WhatsApp: received and checked, ask to send again (with
   * the reason the rider sees), or recorded by staff on the desk phone. Any staff or admin login, from anywhere.
   */
  async conditionVideo(staffId: string, bookingId: string, input: ConditionVideoInput, ip: string | null) {
    await sequelize.transaction(async (t) => {
      const booking = await Booking.findByPk(bookingId, { lock: t.LOCK.UPDATE, transaction: t });
      if (!booking) throw new AppError(404, 'NOT_FOUND', 'Booking not found');
      const type: HandoverType = input.handoverType;
      if (type === 'PICKUP') {
        if (booking.status !== 'CONFIRMED') throw new AppError(409, 'INVALID_TRANSITION', 'The pickup video is checked before the ride starts.');
        const pickup = await Handover.findOne({ where: { bookingId, type: 'PICKUP' }, transaction: t });
        if (!pickup) throw new AppError(409, 'NO_HANDOVER', 'Save the pickup readings first: the rider films the bike they were given.');
        if (pickup.signedAt) throw new AppError(409, 'ALREADY_SIGNED', 'The rider has already signed.');
      } else if (booking.status !== 'ONGOING') {
        throw new AppError(409, 'INVALID_TRANSITION', 'The return video is checked while the bike is out.');
      }
      const confirmed = input.action !== 'RESEND';
      const note = input.action === 'STAFF_RECORDED' ? ['Recorded by staff', input.note].filter(Boolean).join(': ') : input.action === 'RESEND' ? input.note! : null;
      await ConditionVideo.upsert({
        bookingId, type, status: confirmed ? 'CONFIRMED' : 'RESEND', note,
        confirmedAt: confirmed ? new Date() : null, confirmedBy: confirmed ? staffId : null, updatedBy: staffId,
      }, { transaction: t });
      await audit({ id: staffId, ip }, { action: `video.${input.action.toLowerCase()}`, entity: 'booking', entityId: bookingId, diff: { type, note } }, t);
    });
    if (input.action === 'RESEND') {
      const booking = await Booking.findByPk(bookingId, { attributes: ['userId', 'code'] });
      if (booking) await notifyUser(booking.userId, { title: 'Please send the video again', text: `${booking.code}: ${input.note}. Send the video again on WhatsApp.`, data: { bookingId } });
    }
  },

  /** The rider reports a mark the staff missed; it is added to the pickup notes before they sign. */
  async reportMark(userId: string, bookingId: string, note: string) {
    await bookingFor(bookingId, userId);
    const h = await Handover.findOne({ where: { bookingId, type: 'PICKUP' } });
    if (!h) throw new AppError(409, 'NO_HANDOVER', 'Staff have not recorded the bike yet.');
    if (h.signedAt) throw new AppError(409, 'ALREADY_SIGNED', 'This ride has already started.');
    await h.update({ damageNotes: [h.damageNotes, `Rider: ${note}`].filter(Boolean).join('\n') });
  },

  /**
   * The rider signs the rental slip: accepts the terms they agreed to at checkout and proves it is them with their
   * password (or, from app 1.1.0, a drawn signature). Needs the desk's confirmation of the condition video.
   * CONFIRMED → ONGOING, then the signed slip is saved as a frozen PDF.
   */
  async startRide(userId: string, bookingId: string, input: StartRideInput, ctx: SignContext) {
    const booking = await bookingFor(bookingId, userId);
    const user = await User.findByPk(userId, { rejectOnEmpty: true });
    const method = input.password ? 'PASSWORD' as const : 'APP_DRAWN' as const;
    if (input.password && !(user.passwordHash && await verifyPassword(input.password, user.passwordHash))) {
      throw new AppError(422, 'WRONG_PASSWORD', 'That password is not right. Use the one you log in with.');
    }
    if (input.termsVersion && input.termsVersion !== (booking.termsVersion ?? TERMS_VERSION)) {
      throw new AppError(409, 'TERMS_CHANGED', 'Please reload the page to read the terms for this booking.');
    }
    if (input.signaturePng) {
      await putObject(`slips/${bookingId}/app-signature.png`, Buffer.from(input.signaturePng.split(',')[1]!, 'base64'), 'image/png');
    }

    const { started, handover } = await sequelize.transaction(async (t) => {
      const locked = await Booking.findOne({ where: { id: bookingId, userId }, lock: t.LOCK.UPDATE, transaction: t });
      if (!locked) throw new AppError(404, 'NOT_FOUND', 'Booking not found');
      assertTransition(locked.status, 'ONGOING');
      const h = await Handover.findOne({ where: { bookingId, type: 'PICKUP' }, lock: t.LOCK.UPDATE, transaction: t });
      if (!h) throw new AppError(409, 'NO_HANDOVER', 'Staff need to record the bike at the desk first.');
      const video = await ConditionVideo.findOne({ where: { bookingId, type: 'PICKUP' }, transaction: t });
      if (video?.status !== 'CONFIRMED') throw new AppError(409, 'VIDEO_NOT_CONFIRMED', 'Our team needs to check your condition video first.');
      await h.update({
        signedAt: new Date(), signedMethod: method, signedOn: ctx.on, signedPhone: user.phone,
        signedIp: ctx.ip, signedUserAgent: ctx.userAgent?.slice(0, 300) ?? null,
      }, { transaction: t });
      // App 1.1.0 still asks for an emergency contact at signing: keep it on the profile when there is none.
      if (input.emergencyContact) {
        const p = await RiderProfile.findByPk(userId, { transaction: t });
        if (!p?.emergencyPhone) {
          await RiderProfile.upsert({
            userId, fatherName: p?.fatherName ?? null, whatsappPhone: p?.whatsappPhone ?? null, permanentAddress: p?.permanentAddress ?? null,
            emergencyName: input.emergencyContact.name, emergencyPhone: input.emergencyContact.phone, emergencyRelationship: input.emergencyContact.relationship,
          }, { transaction: t });
        }
      }
      return { started: await locked.update({ status: 'ONGOING' }, { transaction: t }), handover: h };
    });

    // After commit: the PDF must not hold the booking lock.
    await freezeSlip(bookingId, handover, 'signed');
    await notifyUser(userId, { title: 'Rental slip signed', text: slipSignedMessage(started.code), data: { bookingId } }).catch(() => {});
    return started;
  },

  /** Rider without a working phone: they type their own password on the desk device. */
  async deskSign(staffId: string, bookingId: string, password: string, ip: string | null, userAgent: string | null) {
    const booking = await bookingFor(bookingId);
    const started = await this.startRide(booking.userId, bookingId, { acceptedTerms: true, password }, { ip, userAgent, on: 'STAFF_DEVICE' });
    await audit({ id: staffId, ip }, { action: 'handover.desk_sign', entity: 'booking', entityId: bookingId, diff: {} });
    return started;
  },

  /** 5-minute link to the frozen signed slip (app 1.1.0 opens /agreement). */
  async signedSlipLink(bookingId: string, origin: string, userId?: string) {
    await bookingFor(bookingId, userId);
    const h = await Handover.findOne({ where: { bookingId, type: 'PICKUP' } });
    if (!h?.slipFileKey) throw new AppError(404, 'NO_AGREEMENT', 'The rental slip has not been signed yet.');
    return presignGet(h.slipFileKey, origin);
  },

  /**
   * Staff inspect the bike after the desk has checked the return video: charges by the slip's rules come out of the
   * deposit, ONGOING → COMPLETED, then the refund → DEPOSIT_SETTLED.
   */
  async recordReturn(staffId: string, bookingId: string, input: ReturnHandoverInput, ip: string | null) {
    const { booking, charges, handover } = await sequelize.transaction(async (t) => {
      const booking = await Booking.findByPk(bookingId, { lock: t.LOCK.UPDATE, transaction: t });
      if (!booking) throw new AppError(404, 'NOT_FOUND', 'Booking not found');
      assertTransition(booking.status, 'COMPLETED');
      const pickup = await Handover.findOne({ where: { bookingId, type: 'PICKUP' }, transaction: t });
      if (!pickup) throw new AppError(409, 'NO_HANDOVER', 'There is no pickup record for this booking.');
      const video = await ConditionVideo.findOne({ where: { bookingId, type: 'RETURN' }, transaction: t });
      if (video?.status !== 'CONFIRMED') throw new AppError(409, 'VIDEO_NOT_CONFIRMED', 'Check the return video first (or mark it recorded by staff).');
      if (input.odometerKm < pickup.odometerKm) throw new AppError(422, 'VALIDATION', 'The odometer reading is below the pickup reading.');
      if (pickup.helmets != null && input.helmetsReturned > pickup.helmets) throw new AppError(422, 'VALIDATION', `Only ${pickup.helmets} helmet(s) were issued.`);
      const model = await VehicleModel.findByPk(booking.vehicleModelId, { rejectOnEmpty: true, transaction: t });
      const returnedAt = input.returnedAt ?? new Date();
      const papersGiven = (pickup.papers ?? []).length > 0;
      const charges = returnCharges(
        { kmIncluded: booking.kmIncluded, endAt: booking.endAt, depositPaise: Number(booking.depositPaise) },
        { extraKmPaise: model.extraKmPaise, pricePerDayPaise: model.priceDayPaise },
        {
          odometerStartKm: pickup.odometerKm, odometerEndKm: input.odometerKm, returnedAt, damagePaise: input.damagePaise,
          helmetsIssued: pickup.helmets ?? 0, helmetsReturned: input.helmetsReturned, papersReturned: papersGiven ? input.papersReturned : true, papersChargePaise: input.papersChargePaise,
        },
      );
      const handover = await Handover.create({
        bookingId, type: 'RETURN', occurredAt: returnedAt, odometerKm: input.odometerKm, fuelLevel: input.fuelLevel ?? null,
        helmets: input.helmetsReturned, papersReturned: papersGiven ? input.papersReturned : null, photos: input.photos,
        damageNotes: input.damageNotes ?? null, staffId, charges,
      }, { transaction: t });
      await Vehicle.update({ odometerKm: input.odometerKm, currentLocationId: booking.returnLocationId }, { where: { id: booking.vehicleId }, transaction: t });
      await booking.update({ status: 'COMPLETED' }, { transaction: t });
      await audit({ id: staffId, ip }, { action: 'handover.return', entity: 'booking', entityId: bookingId, diff: { charges } }, t);
      return { booking, charges, handover };
    });

    if (charges.refundPaise > 0) await paymentService.refund(booking.id, charges.refundPaise, 'deposit');
    await settleDepositIfRefunded(booking.id);
    await freezeSlip(booking.id, handover, 'returned');
    return { booking: await booking.reload(), charges };
  },
};
