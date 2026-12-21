import { QueryTypes, type Transaction } from 'sequelize';
import type { PaymentResultDTO } from '@valleyride/shared';
import { Booking, Coupon, Payment, sequelize } from '../../db';
import { getQueue } from '../../jobs/queue';
import { AppError } from '../../utils/AppError';
import { logger } from '../../utils/logger';
import { audit } from '../../utils/audit';
import { notifyOps, notifyUser } from '../notification/notify';
import { extensionMessage, refundMessage } from '../notification/templates';
import { assertTransition } from '../booking/booking.state';
import { isOverlap } from '../booking/booking.utils';
import { getRazorpay, verifyCheckoutSignature } from './razorpay.client';

/** Amounts for the whole booking after an extension, from quote() over the new window. */
export interface PendingExtension {
  endAt: string; billableDays: number; kmIncluded: number;
  rentalPaise: number; discountPaise: number; feesPaise: number; taxPaise: number; totalPaise: number; tierPct?: number;
}

/**
 * Moves end_at, inside a savepoint so a clash with a booking made meanwhile rolls back only the extension.
 * Returns false when the booking can no longer be extended or the bike is taken; the caller then refunds.
 */
export async function applyExtension(bookingId: string, x: PendingExtension, t: Transaction): Promise<boolean> {
  const booking = await Booking.findByPk(bookingId, { lock: t.LOCK.UPDATE, transaction: t });
  if (!booking || !['CONFIRMED', 'ONGOING'].includes(booking.status)) return false;
  const before = booking.endAt.toISOString();
  try {
    await sequelize.transaction({ transaction: t }, (sp) => booking.update({ ...x, endAt: new Date(x.endAt) }, { transaction: sp }));
  } catch (err) {
    if (isOverlap(err)) return false;
    throw err;
  }
  await audit(null, { action: 'booking.extend', entity: 'booking', entityId: bookingId, diff: { endAt: [before, x.endAt], totalPaise: x.totalPaise } }, t);
  t.afterCommit(() => notifyUser(booking.userId, { title: 'Trip extended', text: extensionMessage({ code: booking.code, endAt: new Date(x.endAt) }), data: { bookingId } }));
  return true;
}

interface RazorpayPaymentEntity { id: string; order_id: string; amount: number; status: string; currency?: string }

function assertPaymentAmount(entity: RazorpayPaymentEntity, amount: number) {
  if (entity.amount !== amount || (entity.currency !== undefined && entity.currency !== 'INR')) {
    throw new AppError(400, 'PAYMENT_AMOUNT_MISMATCH', 'The payment amount or currency does not match this order.');
  }
}

/**
 * The payment row is written before the Razorpay order, so a repeated Idempotency-Key hits UNIQUE(idempotency_key)
 * and returns 409 instead of opening a second order.
 */
async function openOrder(booking: Booking, values: { kind: 'RENTAL' | 'EXTRA'; amountPaise: number; idempotencyKey: string; raw: object | null },
  receipt: string, notes: Record<string, string>) {
  const razorpay = getRazorpay(); // 503 PAYMENTS_UNAVAILABLE before anything is written
  const previous = await Payment.findOne({ where: { idempotencyKey: values.idempotencyKey } });
  if (previous) {
    if (previous.bookingId !== booking.id || previous.kind !== values.kind || Number(previous.amountPaise) !== values.amountPaise || JSON.stringify((previous.raw as { extension?: PendingExtension } | null)?.extension ?? null) !== JSON.stringify((values.raw as { extension?: PendingExtension } | null)?.extension ?? null)) {
      throw new AppError(409, 'IDEMPOTENCY_MISMATCH', 'This payment attempt belongs to another operation.');
    }
    if (previous.providerOrderId) return { id: previous.providerOrderId, amount: Number(previous.amountPaise) };
    const updated = previous.get('updatedAt') as Date;
    if (previous.status !== 'FAILED' && updated.getTime() > Date.now() - 120_000) {
      throw new AppError(409, 'IDEMPOTENCY_IN_PROGRESS', 'The payment order is still being prepared. Check this booking again.');
    }
  }
  // A crashed process may have left the row before obtaining an order. Reuse that row;
  // an unreturned provider order cannot be paid by the client, and duplicate captures are refunded.
  const payment = previous ?? await Payment.create({ bookingId: booking.id, ...values, providerOrderId: null, providerPaymentId: null });
  if (previous) await payment.update({ status: 'CREATED' });
  try {
    const order = await razorpay.orders.create({ amount: values.amountPaise, currency: 'INR', receipt, notes });
    await payment.update({ providerOrderId: order.id });
    return order;
  } catch (err) {
    logger.error({ err, bookingId: booking.id, kind: values.kind }, 'razorpay order failed');
    await payment.update({ status: 'FAILED' });
    throw new AppError(502, 'PAYMENT_PROVIDER', 'Could not start the payment. Please try again.');
  }
}

/** Cash or UPI taken at the desk (see recordDeskPayment): no Razorpay ids behind it. */
export const isDeskPayment = (p: Pick<Payment, 'providerOrderId'>) => !!p.providerOrderId?.startsWith('desk_');

export type DeskMethod = 'CASH' | 'UPI';
/** 'CASH' | 'UPI' when the money was taken or handed back at the desk, else null. */
export const deskMethod = (p: Pick<Payment, 'raw'>): DeskMethod | null => (p.raw as { desk?: { method?: DeskMethod } } | null)?.desk?.method ?? null;

/** Refunds `amountPaise` of one captured payment. A REFUND row is written first, so a provider failure leaves a CREATED row for staff to retry. */
async function refundPayment(p: Payment, amountPaise: number, reason: string): Promise<'processed' | 'pending' | 'failed'> {
  if (isDeskPayment(p)) {
    // Paid in cash or UPI at the desk: the rider collects it there. It stays open until staff mark it handed back.
    await Payment.create({
      bookingId: p.bookingId, kind: 'REFUND', amountPaise, idempotencyKey: null,
      providerOrderId: p.providerOrderId, providerPaymentId: null, raw: { sourcePaymentId: p.id, reason, desk: { method: deskMethod(p) } },
    });
    await audit(null, { action: 'payment.refund_desk_due', entity: 'booking', entityId: p.bookingId, diff: { amountPaise, sourcePaymentId: p.id, reason } });
    return 'pending';
  }
  const row = await Payment.create({
    bookingId: p.bookingId, kind: 'REFUND', amountPaise, idempotencyKey: null,
    providerOrderId: p.providerOrderId, providerPaymentId: null, raw: { sourcePaymentId: p.id, reason },
  });
  try {
    const r = await getRazorpay().payments.refund(p.providerPaymentId!, { amount: amountPaise, notes: { bookingId: p.bookingId, reason } });
    await row.update({ providerPaymentId: r.id, status: r.status === 'processed' ? 'REFUNDED' : 'CREATED', raw: { sourcePaymentId: p.id, reason, refund: r } });
    await audit(null, { action: 'payment.refund', entity: 'booking', entityId: p.bookingId, diff: { refundId: r.id, amountPaise, sourcePaymentId: p.id, reason, status: r.status } });
    return r.status === 'processed' ? 'processed' : 'pending';
  } catch (err) {
    logger.error({ err, bookingId: p.bookingId, paymentId: p.id, amountPaise }, 'razorpay refund failed; needs a manual retry');
    await audit(null, { action: 'payment.refund_failed', entity: 'booking', entityId: p.bookingId, diff: { amountPaise, sourcePaymentId: p.id, reason } });
    return 'failed';
  }
}

/** The booking after a payment, and whether that payment has been refunded (see handleCaptured). */
async function paymentResult(booking: Booking, paymentId: string): Promise<PaymentResultDTO> {
  await booking.reload();
  const refunds = await Payment.count({ where: { bookingId: booking.id, kind: 'REFUND', raw: { sourcePaymentId: paymentId } } });
  return { ...booking.toDTO(), paymentRefunded: refunds > 0 };
}

async function notifyRefund(bookingId: string, amountPaise: number, desk: 'collect' | null) {
  const booking = await Booking.findByPk(bookingId, { attributes: ['userId', 'code'] });
  if (!booking) return;
  await notifyUser(booking.userId, { title: desk ? 'Refund ready at the desk' : 'Refund sent', text: refundMessage({ code: booking.code, amountPaise, desk }), data: { bookingId } });
}

export const paymentService = {
  /** One Razorpay order covers rental + deposit (booking.totalPaise). */
  createOrder(booking: Booking, idempotencyKey: string) {
    return openOrder(booking, { kind: 'RENTAL', amountPaise: booking.totalPaise, idempotencyKey, raw: null },
      booking.code, { bookingId: booking.id, depositPaise: String(booking.depositPaise) });
  },

  /** Order for an extension: the difference between the new and the old total. The new end time waits in `raw`. */
  createExtensionOrder(booking: Booking, amountPaise: number, extension: PendingExtension, idempotencyKey: string) {
    return openOrder(booking, { kind: 'EXTRA', amountPaise, idempotencyKey, raw: { extension } },
      `${booking.code}-X`, { bookingId: booking.id, extendTo: extension.endAt });
  },

  /** Refunds `amountPaise` across the booking's captured payments, newest first, after the cancellation has committed. */
  async refund(bookingId: string, amountPaise: number, reason: string): Promise<{ allProcessed: boolean }> {
    const captured = await Payment.findAll({ where: { bookingId, status: 'CAPTURED' }, order: [['createdAt', 'DESC']] });
    let left = amountPaise;
    let sentPaise = 0;
    let deskPaise = 0;
    let allProcessed = true;
    for (const p of captured) {
      if (left <= 0) break;
      const amount = Math.min(left, Number(p.amountPaise));
      left -= amount;
      const result = await refundPayment(p, amount, reason);
      if (isDeskPayment(p)) deskPaise += amount;
      else if (result !== 'failed') sentPaise += amount;
      if (result !== 'processed') allProcessed = false;
    }
    if (left > 0) { allProcessed = false; logger.error({ bookingId, left }, 'refund exceeds captured payments'); }
    if (sentPaise > 0) await notifyRefund(bookingId, sentPaise, null);
    if (deskPaise > 0) await notifyRefund(bookingId, deskPaise, 'collect');
    return { allProcessed };
  },

  /**
   * The deposit at return: the owner or staff hand it back at the desk in cash or UPI, however the rider paid (owner,
   * 21 December 2026). Written in the return's own transaction, so a completed return always has its deposit record.
   */
  async recordDepositHandedBack(a: { id: string; ip: string | null }, bookingId: string, amountPaise: number, method: DeskMethod | undefined, t: Transaction) {
    await Payment.create({
      bookingId, kind: 'REFUND', amountPaise, idempotencyKey: null, status: 'REFUNDED', providerOrderId: null,
      providerPaymentId: `desk_deposit_${bookingId}`, raw: { reason: 'deposit', desk: { method: method ?? 'CASH', by: a.id } },
    }, { transaction: t });
    await audit(a, { action: 'payment.deposit_desk', entity: 'booking', entityId: bookingId, diff: { amountPaise, method: method ?? 'CASH' } }, t);
  },

  /** A refund the rider had to collect at the desk (they had paid there, then cancelled): staff mark it handed back. */
  async markDeskRefundPaid(a: { id: string; ip: string | null }, bookingId: string, refundId: string, method: DeskMethod) {
    await sequelize.transaction(async (t) => {
      const row = await Payment.findOne({ where: { id: refundId, bookingId, kind: 'REFUND' }, lock: t.LOCK.UPDATE, transaction: t });
      if (!row || !isDeskPayment(row)) throw new AppError(404, 'NOT_FOUND', 'Refund not found');
      if (row.status === 'REFUNDED') return;
      await row.update({ status: 'REFUNDED', providerPaymentId: `desk_rf_${row.id}`, raw: { ...(row.raw as object), desk: { method, by: a.id } } }, { transaction: t });
      await audit(a, { action: 'payment.refund_desk', entity: 'booking', entityId: bookingId, diff: { amountPaise: Number(row.amountPaise), method } }, t);
    });
    await settleDepositIfRefunded(bookingId);
  },

  /** refund.processed: marks the REFUND row and settles a returned booking once none of its refunds are pending. */
  async handleRefundProcessed(entity: { id: string }, raw: unknown) {
    const row = await Payment.findOne({ where: { kind: 'REFUND', providerPaymentId: entity.id } });
    if (!row || row.status === 'REFUNDED') return;
    await row.update({ status: 'REFUNDED', raw: { ...(row.raw as object), processed: raw } });
    await settleDepositIfRefunded(row.bookingId);
  },

  /** refund.failed: Razorpay could not return the money. The row stays open (the deposit is not settled) and staff are told. */
  async handleRefundFailed(entity: { id: string; amount: number }, raw: unknown) {
    const row = await Payment.findOne({ where: { kind: 'REFUND', providerPaymentId: entity.id } });
    if (!row || row.status === 'FAILED') return;
    await row.update({ status: 'FAILED', raw: { ...(row.raw as object), failed: raw } });
    await audit(null, { action: 'payment.refund_failed', entity: 'booking', entityId: row.bookingId, diff: { refundId: entity.id, amountPaise: entity.amount } });
    await notifyOps('Refund failed', `Razorpay refund ${entity.id} (booking ${row.bookingId}) failed. Retry it from the Razorpay dashboard.`);
  },

  /**
   * payment.captured: record the capture and confirm the booking. Safe to call twice. Money that arrives for a hold
   * that has already ended, or for an extension that no longer fits, is refunded rather than kept without a booking.
   */
  async handleCaptured(entity: RazorpayPaymentEntity, raw: unknown) {
    const outcome = await sequelize.transaction(async (t): Promise<{ confirmed?: string; refund?: Payment } | null> => {
      const payment = await Payment.findOne({ where: { providerOrderId: entity.order_id }, lock: t.LOCK.UPDATE, transaction: t });
      if (!payment) {
        logger.warn({ orderId: entity.order_id }, 'captured payment for unknown order');
        return null;
      }
      if (payment.status === 'CAPTURED') return null;
      assertPaymentAmount(entity, Number(payment.amountPaise));
      const superseded = !!(payment.raw as { superseded?: string } | null)?.superseded;
      const pending = (payment.raw as { extension?: PendingExtension } | null)?.extension;
      await payment.update({ status: 'CAPTURED', providerPaymentId: entity.id, raw: pending ? { extension: pending, capture: raw } : raw }, { transaction: t });
      await audit(null, { action: 'payment.captured', entity: 'booking', entityId: payment.bookingId,
        diff: { paymentId: payment.id, kind: payment.kind, amountPaise: entity.amount, providerPaymentId: entity.id } }, t);

      if (payment.kind === 'EXTRA' && pending) {
        return (await applyExtension(payment.bookingId, pending, t)) ? null : { refund: payment };
      }

      const booking = await Booking.findByPk(payment.bookingId, { lock: t.LOCK.UPDATE, transaction: t });
      if (!booking) return null;
      if (superseded || booking.status !== 'PENDING_PAYMENT' || !booking.holdExpiresAt || booking.holdExpiresAt <= new Date() || Number(booking.totalPaise) !== entity.amount) {
        if (booking.status === 'PENDING_PAYMENT' && (!booking.holdExpiresAt || booking.holdExpiresAt <= new Date())) {
          await booking.update({ status: 'EXPIRED', holdExpiresAt: null }, { transaction: t });
        }
        logger.warn({ bookingId: booking.id, status: booking.status }, 'payment captured for a booking that is no longer pending; refunding');
        return { refund: payment };
      }
      assertTransition(booking.status, 'CONFIRMED');
      // S.No. on the rental slip: a running number, given in payment order.
      const [slip] = await sequelize.query<{ no: number }>("SELECT nextval('bookings_slip_no_seq') AS no", { type: QueryTypes.SELECT, transaction: t });
      await booking.update({ status: 'CONFIRMED', holdExpiresAt: null, slipNo: Number(slip!.no) }, { transaction: t });
      if (booking.couponCode) await Coupon.increment('used', { by: 1, where: { code: booking.couponCode }, transaction: t });
      return { confirmed: booking.id };
    });

    // After commit: the confirmation and invoice run in the worker; refunds call Razorpay outside the transaction.
    if (outcome?.confirmed) await getQueue('documents').add('invoicePdf', { bookingId: outcome.confirmed }, { jobId: `invoice-${outcome.confirmed}` });
    if (outcome?.refund) {
      const p = outcome.refund;
      const reason = p.kind === 'EXTRA' ? 'extension not possible' : 'paid after the hold ended';
      if ((await refundPayment(p, Number(p.amountPaise), reason)) !== 'failed') await notifyRefund(p.bookingId, Number(p.amountPaise), isDeskPayment(p) ? 'collect' : null);
    }
  },

  /**
   * Checkout success callback (web and app): the signed result is verified, then the payment is fetched from Razorpay
   * and, if captured (or captured here when the account captures manually), confirmed through the same handleCaptured
   * the webhook uses. Either can arrive first; the second is a no-op. Bookings therefore confirm even where the webhook
   * cannot reach the API (local development), and the webhook still catches payments whose callback never returns.
   */
  async verifyCheckout(userId: string, input: { orderId: string; paymentId: string; signature: string }) {
    if (!verifyCheckoutSignature(input.orderId, input.paymentId, input.signature)) throw new AppError(400, 'BAD_SIGNATURE', 'Payment signature does not match');
    const payment = await Payment.findOne({ where: { providerOrderId: input.orderId } });
    const booking = payment && (await Booking.findOne({ where: { id: payment.bookingId, userId } }));
    if (!payment || !booking) throw new AppError(404, 'NOT_FOUND', 'Order not found');
    let p = await getRazorpay().payments.fetch(input.paymentId) as unknown as RazorpayPaymentEntity;
    if (p.order_id !== input.orderId) throw new AppError(400, 'BAD_SIGNATURE', 'Payment is for another order');
    assertPaymentAmount(p, Number(payment.amountPaise));
    if (p.status === 'authorized') p = await getRazorpay().payments.capture(input.paymentId, Number(payment.amountPaise), 'INR') as unknown as RazorpayPaymentEntity;
    if (p.status === 'captured') await this.handleCaptured(p, { source: 'checkout', payment: p });
    return paymentResult(booking, payment.id);
  },

  /**
   * Staff take the rent and deposit at the desk (cash or UPI) for a live hold. It confirms through the same
   * handleCaptured as an online payment: slip number, coupon use, invoice. A Razorpay order the rider opened for the
   * same hold is then refunded if it is ever paid too.
   */
  async recordDeskPayment(a: { id: string; ip: string | null }, bookingId: string, input: { method: DeskMethod; reference?: string }) {
    const orderId = `desk_${bookingId}`;
    const desk = { method: input.method, reference: input.reference ?? null, by: a.id };
    // One desk payment per booking: the booking row is locked, so two staff (or two clicks) cannot record it twice.
    const amount = await sequelize.transaction(async (t) => {
      const booking = await Booking.findByPk(bookingId, { lock: t.LOCK.UPDATE, transaction: t });
      if (!booking) throw new AppError(404, 'NOT_FOUND', 'Booking not found');
      if (booking.status !== 'PENDING_PAYMENT' || !booking.holdExpiresAt || booking.holdExpiresAt <= new Date()) {
        if (booking.slipNo) throw new AppError(409, 'ALREADY_PAID', 'This booking is already paid.');
        throw new AppError(409, 'HOLD_ENDED', 'This hold has ended. Ask the rider to book again on the website, then take the payment.');
      }
      const values = { bookingId, kind: 'RENTAL' as const, amountPaise: Number(booking.totalPaise), idempotencyKey: null, providerOrderId: orderId, providerPaymentId: null, raw: { desk } };
      const previous = await Payment.findOne({ where: { providerOrderId: orderId, kind: 'RENTAL' }, transaction: t });
      if (previous) await previous.update({ amountPaise: values.amountPaise, raw: values.raw }, { transaction: t });
      else await Payment.create(values, { transaction: t });
      await audit(a, { action: 'payment.desk', entity: 'booking', entityId: bookingId, diff: { amountPaise: values.amountPaise, ...desk } }, t);
      return values.amountPaise;
    });
    await this.handleCaptured({ id: orderId, order_id: orderId, amount, status: 'captured', currency: 'INR' }, { desk });
    const booking = (await Booking.findByPk(bookingId))!;
    if (booking.status !== 'CONFIRMED') throw new AppError(409, 'HOLD_ENDED', 'The hold ended while saving. Give the money back and ask the rider to book again on the website.');
    return booking.toDTO();
  },

  /** Development only (mock orders): runs the same capture/failure code the webhook would, for the rider's own order. */
  async simulate(userId: string, orderId: string, outcome: 'captured' | 'failed') {
    const payment = await Payment.findOne({ where: { providerOrderId: orderId } });
    const booking = payment && (await Booking.findOne({ where: { id: payment.bookingId, userId } }));
    if (!payment || !booking) throw new AppError(404, 'NOT_FOUND', 'Order not found');
    const entity = { id: `pay_mock_${Date.now().toString(36)}`, order_id: orderId, amount: Number(payment.amountPaise), status: outcome };
    const raw = { mock: true, event: `payment.${outcome}` };
    if (outcome === 'captured') await this.handleCaptured(entity, raw); else await this.handleFailed(entity, raw);
    return paymentResult(booking, payment.id);
  },

  /** payment.failed: the hold stays until it expires, so the customer can retry. */
  async handleFailed(entity: RazorpayPaymentEntity, raw: unknown) {
    await Payment.update(
      { status: 'FAILED', providerPaymentId: entity.id, raw },
      { where: { providerOrderId: entity.order_id, status: 'CREATED' } },
    );
  },
};

/** COMPLETED → DEPOSIT_SETTLED once every deposit refund has gone through (none still pending or failed). */
export async function settleDepositIfRefunded(bookingId: string) {
  const open = await Payment.count({ where: { bookingId, kind: 'REFUND', status: ['CREATED', 'FAILED'] } });
  if (open) return false;
  const [n] = await Booking.update({ status: 'DEPOSIT_SETTLED' }, { where: { id: bookingId, status: 'COMPLETED' } });
  return n > 0;
}
