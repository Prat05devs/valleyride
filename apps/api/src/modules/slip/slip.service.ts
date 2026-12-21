import { TERMS_VERSION, type ReturnCharges, type SignMethod, type VehiclePaper, type VehicleCategory } from '@valleyride/shared';
import {
  Booking, BookingCheckin, ConditionVideo, CustomerDocument, Handover, Payment, User, Vehicle, VehicleModel,
} from '../../db';
import { env } from '../../config/env';
import { deskMethod, isDeskPayment } from '../payment/payment.service';
import { AppError } from '../../utils/AppError';
import { sealId, sealMatches, sealOf, type SlipStage } from './seal';

/** The support line printed in the slip's header and on the condition-video line (never the Capital number). */
export const SLIP_SUPPORT_PHONE = '+919762697523';

const CATEGORY: Record<VehicleCategory, string> = { SCOOTER: 'Scooter', MOTORCYCLE: 'Motorcycle', ADVENTURE: 'Adventure motorcycle' };

export interface SlipCustomerSeal { name: string; idLine: string | null; methodLine: string; at: Date }

/** Everything printed on one rental slip. Unknown fields are null and print as "—". */
export interface SlipData {
  code: string; slipNo: number | null; issuedAt: Date; stage: SlipStage; statusLabel: string;
  customer: {
    name: string; mobile: string; fatherName: string | null; whatsapp: string | null; address: string | null;
    arrivingFrom: string | null; stayName: string | null; roomNo: string | null; destination: string | null;
    emergency: string | null; idLabel: string; idNumber: string | null; dlNumber: string | null;
  };
  vehicle: {
    type: string; model: string; registrationNo: string; colour: string | null; startKm: number | null;
    kmIncluded: number; extraKmPaise: number; helmetsIssued: number | null; papers: VehiclePaper[] | null;
  };
  rental: {
    pickupAt: Date; returnAt: Date; givenAt: Date | null; returnedAt: Date | null; pricePerDayPaise: number; days: number;
    rentPaise: number; depositPaise: number; advancePaidPaise: number; advanceNote: string; balance: string;
  };
  terms: { version: string; acceptedAt: Date | null };
  video: string | null;
  customerSeal: SlipCustomerSeal | null;
  staffSeal: { at: Date; handedOverBy: string | null; sealId: string; verifyUrl: string };
  inspection: { at: Date; by: string | null; refundPaise: number; owedPaise: number } | null;
}

const inr = (paise: number) => `₹${(paise / 100).toLocaleString('en-IN', { minimumFractionDigits: 0, maximumFractionDigits: 2 })}`;
const firstName = (s: string | null | undefined) => s?.trim().split(/\s+/)[0] ?? null;
const maskId = (type: string, last: string) => (type === 'AADHAAR' ? `XXXX XXXX ${last}` : `•••• ${last}`);

const SIGN_LINE: Record<SignMethod, string> = {
  PASSWORD: 'Confirmed with account password', OTP: 'OTP verified', AADHAAR_ESIGN: 'Aadhaar eSign', APP_DRAWN: 'Signed in the Valley Ride app',
};

/** "Extra km ₹342 + late ₹150 = ₹492 from deposit · refund ₹4,508". */
function balanceLine(c: ReturnCharges) {
  const items = [
    c.extraKmPaise + c.extraKmTaxPaise > 0 ? `extra km ${inr(c.extraKmPaise + c.extraKmTaxPaise)}` : null,
    c.lateFeePaise + c.lateFeeTaxPaise > 0 ? `late ${inr(c.lateFeePaise + c.lateFeeTaxPaise)}` : null,
    c.helmetsPaise ? `helmet${c.helmetsMissing > 1 ? `s ×${c.helmetsMissing}` : ''} ${inr(c.helmetsPaise)}` : null,
    c.papersPaise ? `papers ${inr(c.papersPaise)}` : null,
    c.damagePaise ? `damage ${inr(c.damagePaise)}` : null,
  ].filter(Boolean) as string[];
  if (!items.length) return `No charges · deposit ${inr(c.refundPaise)} refunded`;
  const sum = `${items.join(' + ')}${items.length > 1 ? ` = ${inr(c.deductionPaise)}` : ''}`;
  return c.owedPaise > 0 ? `${sum}; ${inr(c.owedPaise)} more than the deposit is due` : `${sum} from deposit · refund ${inr(c.refundPaise)}`;
}

async function load(bookingId: string) {
  const booking = await Booking.findByPk(bookingId);
  if (!booking) throw new AppError(404, 'NOT_FOUND', 'Booking not found');
  const [user, vehicle, model, checkin, handovers, videos, docs, payments] = await Promise.all([
    User.findByPk(booking.userId, { attributes: ['fullName', 'phone'] }),
    Vehicle.findByPk(booking.vehicleId, { attributes: ['registrationNo', 'colour'] }),
    VehicleModel.findByPk(booking.vehicleModelId, { rejectOnEmpty: true }),
    BookingCheckin.findByPk(bookingId),
    Handover.findAll({ where: { bookingId } }),
    ConditionVideo.findAll({ where: { bookingId } }),
    CustomerDocument.findAll({ where: { userId: booking.userId }, order: [['createdAt', 'DESC']] }),
    Payment.findAll({ where: { bookingId, status: ['CAPTURED', 'REFUNDED'] }, attributes: ['kind', 'amountPaise', 'createdAt', 'providerOrderId', 'raw'] }),
  ]);
  const pickup = handovers.find((h) => h.type === 'PICKUP') ?? null;
  const ret = handovers.find((h) => h.type === 'RETURN') ?? null;
  const staffIds = [pickup?.staffId, ret?.staffId, ...videos.map((v) => v.confirmedBy)].filter(Boolean) as string[];
  const staff = staffIds.length ? await User.findAll({ where: { id: [...new Set(staffIds)] }, attributes: ['id', 'fullName'] }) : [];
  const staffName = (id: string | null | undefined) => firstName(staff.find((s) => s.id === id)?.fullName);
  return { booking, user, vehicle, model, checkin, pickup, ret, videos, docs, payments, staffName };
}
type Loaded = Awaited<ReturnType<typeof load>>;

function stageOf(l: Loaded): SlipStage {
  if (l.ret) return 'RETURNED';
  if (l.pickup?.signedAt) return 'SIGNED';
  return 'PAID';
}

/** The facts each stage seals: what a printed slip of that stage shows and must not be altered. */
function factsFor(l: Loaded, stage: SlipStage): (string | number | null)[] {
  const b = l.booking;
  const base = [b.code, b.slipNo, l.model.name, l.vehicle?.registrationNo ?? null, b.startAt.toISOString(), b.endAt.toISOString(),
    Number(b.totalPaise) - Number(b.depositPaise), Number(b.depositPaise)];
  if (stage === 'PAID') return base;
  const signed = [...base, l.pickup!.signedAt!.toISOString(), l.pickup!.signedMethod, l.pickup!.odometerKm, l.pickup!.helmets];
  if (stage === 'SIGNED') return signed;
  return [...signed, l.ret!.occurredAt.toISOString(), l.ret!.charges?.deductionPaise ?? 0, l.ret!.charges?.refundPaise ?? 0];
}

function verifyUrl(code: string, stage: SlipStage, seal: string) {
  return `${env.SITE_URL.replace(/\/+$/, '')}/slip/${code}?st=${stage}&s=${seal}`;
}

export const slipService = {
  /** Draws from the database every time, so a download is always up to date. Available once the booking is paid. */
  async build(bookingId: string, userId?: string): Promise<SlipData> {
    const l = await load(bookingId);
    const b = l.booking;
    if (userId && b.userId !== userId) throw new AppError(404, 'NOT_FOUND', 'Booking not found');
    if (['PENDING_PAYMENT', 'EXPIRED', 'CANCELLED'].includes(b.status)) throw new AppError(409, 'NO_SLIP', 'The rental slip is issued once the booking is paid.');

    const stage = stageOf(l);
    const seal = sealOf(stage, factsFor(l, stage));
    const c = l.checkin;
    const idDoc = l.docs.find((d) => d.type !== 'DL' && d.status !== 'REJECTED');
    const dl = l.docs.find((d) => d.type === 'DL' && d.status !== 'REJECTED');
    const idLast = idDoc?.numberMasked.replace(/\D/g, '').slice(-4) || idDoc?.numberMasked.slice(-4) || null;
    const idNumber = idDoc && idLast ? maskId(idDoc.type, idLast) : null;
    const name = c?.fullName ?? l.user?.fullName ?? '—';
    const pickupVideo = l.videos.find((v) => v.type === 'PICKUP' && v.status === 'CONFIRMED');
    const rentPaise = Number(b.totalPaise) - Number(b.depositPaise);
    const deskRow = l.payments.find((p) => p.kind === 'RENTAL' && isDeskPayment(p));
    const desk = deskRow ? deskMethod(deskRow) ?? 'CASH' : null;
    const paidPaise = l.payments.filter((p) => p.kind === 'RENTAL' || p.kind === 'EXTRA').reduce((s, p) => s + Number(p.amountPaise), 0);
    const charges = l.ret?.charges ?? null;
    const statusLabel = stage === 'RETURNED' ? 'COMPLETED' : stage === 'SIGNED' ? 'PAID · RIDE STARTED' : c ? 'PAID · CHECKED IN' : 'PAID · CONFIRMED';

    return {
      code: b.code, slipNo: b.slipNo == null ? null : Number(b.slipNo), issuedAt: new Date(), stage, statusLabel,
      customer: {
        name, mobile: l.user?.phone ?? '—', fatherName: c?.fatherName ?? null, whatsapp: c?.whatsappPhone ?? null,
        address: c?.permanentAddress ?? null, arrivingFrom: c?.arrivingFrom ?? null,
        stayName: c ? (c.stayType === 'DORM_HUB' ? 'Dorm Hub' : c.stayName) : null,
        roomNo: c ? (c.stayType === 'DORM_HUB' ? c.dormRoomNo : '—') : null, destination: c?.destination ?? null,
        emergency: c ? `${c.emergencyContact.name} (${c.emergencyContact.relationship}) · ${c.emergencyContact.phone}` : null,
        idLabel: idDoc?.type === 'PASSPORT' ? 'Passport no' : 'Aadhaar no', idNumber, dlNumber: dl?.number ?? (dl ? dl.numberMasked : null),
      },
      vehicle: {
        type: CATEGORY[l.model.category] ?? l.model.category, model: l.model.name, registrationNo: l.vehicle?.registrationNo ?? '—',
        colour: l.vehicle?.colour ?? null, startKm: l.pickup?.odometerKm ?? null, kmIncluded: b.kmIncluded, extraKmPaise: l.model.extraKmPaise,
        helmetsIssued: l.pickup?.helmets ?? null, papers: l.pickup ? l.pickup.papers : null,
      },
      rental: {
        pickupAt: b.startAt, returnAt: b.endAt, givenAt: l.pickup?.signedAt ?? null, returnedAt: l.ret?.occurredAt ?? null,
        pricePerDayPaise: l.model.priceDayPaise, days: b.billableDays, rentPaise, depositPaise: Number(b.depositPaise),
        advancePaidPaise: paidPaise, advanceNote: paidPaise ? `${desk ? `at the desk, ${desk === 'UPI' ? 'UPI' : 'cash'}` : 'online, Razorpay'} (rent ${inr(rentPaise)} + deposit ${inr(Number(b.depositPaise))})` : '',
        balance: charges ? balanceLine(charges) : 'Settled at return',
      },
      terms: { version: b.termsVersion ?? TERMS_VERSION, acceptedAt: b.termsAcceptedAt },
      video: pickupVideo ? `Condition video: ${pickupVideo.uploadedAt ? 'uploaded on valleyride.in' : pickupVideo.note ? 'made at the desk' : `received on WhatsApp (${SLIP_SUPPORT_PHONE.replace(/^\+91(\d{5})(\d{5})$/, '+91 $1 $2')})`} and checked by ${l.staffName(pickupVideo.confirmedBy) ?? 'staff'}${pickupVideo.note ? ` (${pickupVideo.note.toLowerCase()})` : ''}` : null,
      customerSeal: l.pickup?.signedAt ? {
        name, idLine: idNumber ? `${idDoc!.type === 'PASSPORT' ? 'Passport' : 'Aadhaar'} ${idNumber}` : null,
        methodLine: `${SIGN_LINE[(l.pickup.signedMethod ?? 'APP_DRAWN') as SignMethod]}${l.pickup.signedOn === 'STAFF_DEVICE' ? ' on the desk device' : ''}${l.pickup.signedPhone ? ` · ${l.pickup.signedPhone.replace(/^\+91(\d{5})(\d{5})$/, '+91 $1 $2')}` : ''}`,
        at: l.pickup.signedAt,
      } : null,
      staffSeal: {
        at: l.pickup?.occurredAt ?? l.payments.find((p) => p.kind === 'RENTAL')?.createdAt ?? b.createdAt,
        handedOverBy: l.pickup ? l.staffName(l.pickup.staffId) : null,
        sealId: sealId(seal), verifyUrl: verifyUrl(b.code, stage, seal),
      },
      inspection: l.ret ? { at: l.ret.occurredAt, by: l.staffName(l.ret.staffId), refundPaise: charges?.refundPaise ?? 0, owedPaise: charges?.owedPaise ?? 0 } : null,
    };
  },

  /** Public check behind the QR code: genuine or not, and the current key figures (name shortened, no contact or ID). */
  async verify(code: string, stage: SlipStage, seal: string) {
    const booking = await Booking.findOne({ where: { code }, attributes: ['id', 'status'] });
    if (!booking || ['PENDING_PAYMENT', 'EXPIRED', 'CANCELLED'].includes(booking.status)) throw new AppError(404, 'NOT_FOUND', 'No slip with this booking reference.');
    const l = await load(booking.id);
    const order: SlipStage[] = ['PAID', 'SIGNED', 'RETURNED'];
    const reached = order.indexOf(stage) <= order.indexOf(stageOf(l));
    const genuine = reached && sealMatches(stage, factsFor(l, stage), seal);
    const name = (l.checkin?.fullName ?? l.user?.fullName ?? '').trim().split(/\s+/);
    return {
      genuine, current: stageOf(l) === stage, code: l.booking.code, slipNo: l.booking.slipNo == null ? null : Number(l.booking.slipNo),
      rider: name[0] ? `${name[0]}${name.length > 1 ? ` ${name[name.length - 1]![0]}.` : ''}` : null,
      model: l.model.name, registrationNo: l.vehicle?.registrationNo ?? null,
      startAt: l.booking.startAt.toISOString(), endAt: l.booking.endAt.toISOString(),
      rentPaise: Number(l.booking.totalPaise) - Number(l.booking.depositPaise), depositPaise: Number(l.booking.depositPaise),
      stage: stageOf(l), sealId: sealId(seal),
    };
  },
};

