import type { Readable } from 'node:stream';
import type { Transaction } from 'sequelize';
import { Op } from 'sequelize';
import {
  MAX_VIDEO_BYTES, VIDEO_CONTENT_TYPES, VIDEO_KEEP_DAYS,
  type ConditionVideoDTO, type ConditionVideoInput, type ConditionVideoLinks, type HandoverType,
} from '@valleyride/shared';
import { Booking, ConditionVideo, Handover, sequelize, User, Vehicle } from '../../db';
import { AppError } from '../../utils/AppError';
import { audit } from '../../utils/audit';
import { logger } from '../../utils/logger';
import { notifyUser } from '../notification/notify';
import { deleteObject, hasRoomFor, newFileKey, presignGet, putStream, sweepLocal } from '../storage/storage';

const PREFIX = 'videos';
const KEEP_MS = VIDEO_KEEP_DAYS * 86_400_000;
const LINK_TTL = 60 * 60; // long enough to watch and to finish a slow download

export async function videoDTO(v: ConditionVideo | undefined): Promise<ConditionVideoDTO> {
  if (!v) return { status: 'WAITING', note: null, confirmedAt: null, confirmedBy: null, updatedAt: null, file: null };
  const by = v.confirmedBy ? await User.findByPk(v.confirmedBy, { attributes: ['fullName'] }) : null;
  return {
    status: v.status, note: v.note, confirmedAt: v.confirmedAt ? v.confirmedAt.toISOString() : null,
    confirmedBy: by?.fullName?.split(/\s+/)[0] ?? (v.confirmedBy ? 'Staff' : null), updatedAt: v.updatedAt.toISOString(),
    file: v.uploadedAt ? {
      uploadedAt: v.uploadedAt.toISOString(), deletesAt: new Date(v.uploadedAt.getTime() + KEEP_MS).toISOString(),
      sizeBytes: v.fileSize ?? 0, available: !!v.fileKey,
    } : null,
  };
}

/** The pickup video belongs between the desk's readings and the signature, the return video to a ride in progress. */
async function assertVideoMoment(booking: Booking | null, type: HandoverType, t?: Transaction): Promise<Booking> {
  if (!booking) throw new AppError(404, 'NOT_FOUND', 'Booking not found');
  if (type === 'PICKUP') {
    if (booking.status !== 'CONFIRMED') throw new AppError(409, 'INVALID_TRANSITION', 'The pickup video is checked before the ride starts.');
    const pickup = await Handover.findOne({ where: { bookingId: booking.id, type: 'PICKUP' }, transaction: t });
    if (!pickup) throw new AppError(409, 'NO_HANDOVER', 'Save the pickup readings first: the rider films the bike they were given.');
    if (pickup.signedAt) throw new AppError(409, 'ALREADY_SIGNED', 'The rider has already signed.');
  } else if (booking.status !== 'ONGOING') {
    throw new AppError(409, 'INVALID_TRANSITION', 'The return video is checked while the bike is out.');
  }
  return booking;
}

async function assertNotChecked(bookingId: string, type: HandoverType, t?: Transaction) {
  const row = await ConditionVideo.findOne({ where: { bookingId, type }, transaction: t });
  if (row?.status === 'CONFIRMED') throw new AppError(409, 'VIDEO_ALREADY_CHECKED', 'Our team has already checked this video.');
  return row;
}

const discard = (key: string) => deleteObject(key).catch((err) => logger.error({ err, key }, 'condition video not deleted; the clean-up job will retry'));

export const conditionVideoService = {
  /**
   * Saves the video as it arrives (it is never held in memory). `ownerId` limits a rider to their own booking; staff
   * pass undefined. A new upload replaces the last one until the desk has checked it.
   */
  async upload(actor: { id: string; ip: string | null }, ownerId: string | undefined, bookingId: string, type: HandoverType, file: { body: Readable; contentType: string; length: number }) {
    if (!(VIDEO_CONTENT_TYPES as readonly string[]).includes(file.contentType)) throw new AppError(415, 'UNSUPPORTED_VIDEO', 'Upload a video (MP4, MOV, WebM or 3GP).');
    if (!Number.isInteger(file.length) || file.length <= 0) throw new AppError(422, 'EMPTY_VIDEO', 'That video is empty. Please record it again.');
    if (file.length > MAX_VIDEO_BYTES) throw new AppError(413, 'VIDEO_TOO_LARGE', `That video is over ${MAX_VIDEO_BYTES / 1024 / 1024} MB. Record a shorter one, or send it on WhatsApp.`);
    const where = ownerId ? { id: bookingId, userId: ownerId } : { id: bookingId };
    await assertVideoMoment(await Booking.findOne({ where }), type);
    await assertNotChecked(bookingId, type);
    if (!(await hasRoomFor(file.length))) {
      logger.error({ bookingId }, 'condition video refused: the disk is nearly full');
      throw new AppError(503, 'VIDEO_STORAGE_FULL', 'We can\'t take uploads right now. Please send the video on WhatsApp.');
    }

    const key = newFileKey(`${PREFIX}/${bookingId}`, file.contentType);
    await putStream(key, file.body, file.contentType, file.length);
    let replaced: string | null;
    try {
      // Checked again under the lock: the desk may have confirmed, or the rider signed, while the video was uploading.
      replaced = await sequelize.transaction(async (t) => {
        const booking = await Booking.findOne({ where, lock: t.LOCK.UPDATE, transaction: t });
        await assertVideoMoment(booking, type, t);
        const old = await assertNotChecked(bookingId, type, t);
        await ConditionVideo.upsert({
          bookingId, type, status: 'WAITING', note: null, confirmedAt: null, confirmedBy: null,
          fileKey: key, fileSize: file.length, uploadedAt: new Date(), updatedBy: actor.id,
        }, { transaction: t });
        await audit(actor, { action: 'video.upload', entity: 'booking', entityId: bookingId, diff: { type, sizeBytes: file.length } }, t);
        return old?.fileKey ?? null;
      });
    } catch (err) {
      await discard(key);
      throw err;
    }
    if (replaced) await discard(replaced);
  },

  /**
   * The desk's answer to the condition video (uploaded, or sent on WhatsApp): received and checked, ask to send again
   * (with the reason the rider sees), or recorded by staff on the desk phone. Any staff or admin login, from anywhere.
   */
  async answer(staffId: string, bookingId: string, input: ConditionVideoInput, ip: string | null) {
    const type: HandoverType = input.handoverType;
    const booking = await sequelize.transaction(async (t) => {
      const locked = await assertVideoMoment(await Booking.findByPk(bookingId, { lock: t.LOCK.UPDATE, transaction: t }), type, t);
      if (input.uploadedAt) {
        const row = await ConditionVideo.findOne({ where: { bookingId, type }, transaction: t });
        if (row?.uploadedAt?.toISOString() !== input.uploadedAt) throw new AppError(409, 'VIDEO_REPLACED', 'The rider has just sent a new video. Watch that one first.');
      }
      const confirmed = input.action !== 'RESEND';
      const note = input.action === 'STAFF_RECORDED' ? ['Recorded by staff', input.note].filter(Boolean).join(': ') : input.action === 'RESEND' ? input.note! : null;
      await ConditionVideo.upsert({
        bookingId, type, status: confirmed ? 'CONFIRMED' : 'RESEND', note,
        confirmedAt: confirmed ? new Date() : null, confirmedBy: confirmed ? staffId : null, updatedBy: staffId,
      }, { transaction: t });
      await audit({ id: staffId, ip }, { action: `video.${input.action.toLowerCase()}`, entity: 'booking', entityId: bookingId, diff: { type, note } }, t);
      return locked;
    });
    if (input.action === 'RESEND') {
      await notifyUser(booking.userId, { title: 'Please send the video again', text: `${booking.code}: ${input.note}. Open your booking to send the video again.`, data: { bookingId } });
    }
  },

  /** Staff: links to watch and to download the video, e.g. VR-1234-pickup-UK07AB1234.mp4. */
  async links(bookingId: string, type: HandoverType, origin: string): Promise<ConditionVideoLinks> {
    const row = await ConditionVideo.findOne({ where: { bookingId, type } });
    if (!row?.fileKey) {
      throw new AppError(404, 'NO_VIDEO', row?.uploadedAt ? `This video was deleted ${VIDEO_KEEP_DAYS} days after it was uploaded.` : 'No video has been uploaded for this step.');
    }
    const booking = await Booking.findByPk(bookingId, { attributes: ['code', 'vehicleId'], rejectOnEmpty: true });
    const vehicle = await Vehicle.findByPk(booking.vehicleId, { attributes: ['registrationNo'] });
    const name = [booking.code, type.toLowerCase(), vehicle?.registrationNo.replace(/[^A-Za-z0-9]/g, '')].filter(Boolean).join('-');
    const downloadAs = `${name}.${row.fileKey.split('.').pop()}`;
    return {
      watchUrl: await presignGet(row.fileKey, origin, { ttl: LINK_TTL }),
      downloadUrl: await presignGet(row.fileKey, origin, { ttl: LINK_TTL, downloadAs }),
      expiresInSeconds: LINK_TTL,
    };
  },

  /** Deletes videos uploaded more than 10 days ago. The record of who checked them stays. */
  async deleteExpired(now = new Date()) {
    const cutoff = new Date(now.getTime() - KEEP_MS);
    const rows = await ConditionVideo.findAll({ where: { fileKey: { [Op.ne]: null }, uploadedAt: { [Op.lte]: cutoff } } });
    let deleted = 0;
    for (const row of rows) {
      const fileKey = row.fileKey!;
      try {
        await deleteObject(fileKey);
        // Matched on the key, so a video uploaded again in the meantime is left alone.
        await ConditionVideo.update({ fileKey: null }, { where: { bookingId: row.bookingId, type: row.type, fileKey }, silent: true });
        deleted += 1;
      } catch (err) { logger.error({ err, bookingId: row.bookingId }, 'expired condition video not deleted; retrying next hour'); }
    }
    // Anything left on disk without a row: a crash mid-upload, or a replaced file that could not be deleted.
    // One day later than the rows, so it never removes a file the database still lists.
    const strays = await sweepLocal(PREFIX, new Date(cutoff.getTime() - 86_400_000));
    return { deleted, strays };
  },
};
