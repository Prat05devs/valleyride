import type { DeskPaymentInput } from '@valleyride/shared';
import type { Actor } from '../../utils/audit';
import { paymentService } from '../payment/payment.service';

/**
 * The Dorm Hub desk (owner, 21 December 2026): riders who pay in cash or UPI. Everyone books on the website, also at
 * the desk; nothing is reserved ahead for desk payment. Staff take the money for the hold the rider just made on their
 * phone (they show the booking code), and it becomes an ordinary confirmed booking: slip, video, signature.
 */
export const deskService = {
  pay(a: Actor, bookingId: string, input: DeskPaymentInput) {
    return paymentService.recordDeskPayment({ id: a.id, ip: a.ip ?? null }, bookingId, input);
  },
  refundHandedBack(a: Actor, bookingId: string, refundId: string, method: DeskPaymentInput['method']) {
    return paymentService.markDeskRefundPaid({ id: a.id, ip: a.ip ?? null }, bookingId, refundId, method);
  },
};
