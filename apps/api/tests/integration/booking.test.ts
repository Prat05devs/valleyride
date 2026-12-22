import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { QueryTypes } from 'sequelize';
import { quote, splitInclusiveGst } from '@valleyride/shared';
import { app, ids, loginAs, loginWith, newKey, request, signWebhook, TEST_PASSWORD, window } from './helpers';
import { sequelize } from '../../src/db';
import { invalidate } from '../../src/utils/cache';
import { closeQueues } from '../../src/jobs/queue';
import { videoCleanup } from '../../src/jobs/processors/videoCleanup';
import { holdExpiry } from '../../src/jobs/processors/holdExpiry';

// Razorpay is replaced with a fake that returns a new order id per call.
let orderSeq = 0;
const orderAmounts = new Map<string, number>();
vi.mock('../../src/modules/payment/razorpay.client', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../src/modules/payment/razorpay.client')>();
  return {
    ...real,
    getRazorpay: () => ({
      orders: { create: async (o: { amount: number }) => { const id = `order_test_${++orderSeq}`; orderAmounts.set(id, o.amount); return { id, amount: o.amount }; } },
      payments: {
        // pay_for_<orderId>: an authorized payment the API must capture (manual-capture accounts)
        fetch: async (id: string) => ({ id, order_id: id.replace('pay_for_', ''), amount: orderAmounts.get(id.replace('pay_for_', '')), status: 'authorized' }),
        capture: async (id: string, amount: number) => ({ id, order_id: id.replace('pay_for_', ''), amount, status: 'captured' }),
        refund: async (paymentId: string, o: { amount: number }) => ({ id: `rfnd_test_${++orderSeq}`, payment_id: paymentId, amount: o.amount, status: 'processed' }) },
    }),
  };
});

let fixture: Awaited<ReturnType<typeof ids>>;
beforeAll(async () => { fixture = await ids(); });
afterAll(async () => { await closeQueues(); await sequelize.close(); });

const bookingBody = (slug: string, w: { startAt: string; endAt: string }, hub = fixture.locations[0]) => ({
  vehicleModelId: fixture.model[slug],
  pickupLocationId: hub,
  returnLocationId: hub,
  ...w,
});

describe('public catalogue', () => {
  it('serves only the public payment key at runtime without caching credentials', async () => {
    const res = await request(app).get('/api/v1/payments/config').expect(200);
    expect(res.headers['cache-control']).toBe('no-store');
    expect(res.body.data).toEqual({ keyId: 'rzp_test_dummy', enabled: true, mode: 'test', currency: 'INR' });
    expect(JSON.stringify(res.body)).not.toContain('whsec_test');
  });
  it('GET /health', async () => {
    await request(app).get('/health').expect(200, { ok: true });
  });

  it('readiness checks PostgreSQL and Redis', async () => {
    await request(app).get('/ready').expect(200, { ok: true });
  });

  it('readiness fails when the database is unavailable while liveness stays healthy', async () => {
    const probe = vi.spyOn(sequelize, 'authenticate').mockRejectedValueOnce(new Error('database unavailable'));
    try {
      await request(app).get('/ready').expect(503, { ok: false });
      await request(app).get('/health').expect(200, { ok: true });
    } finally { probe.mockRestore(); }
  });

  it('lists the 4 models cheapest first, in the { data, meta.requestId } envelope', async () => {
    const res = await request(app).get('/api/v1/vehicle-models').expect(200);
    expect(res.body.data.map((m: any) => m.slug)).toEqual(['activa-125', 'hunter-350', 'scram-440', 'himalayan-450']);
    expect(res.body.data[0].pricePerDayPaise).toBe(64_900);
    expect(res.body.meta.requestId).toBeTruthy();
  });

  it('returns free units per model', async () => {
    const res = await request(app).get('/api/v1/availability').query({ ...window(60), pickup: fixture.locations[0] }).expect(200);
    const free = Object.fromEntries(res.body.data.map((r: any) => [r.model_id, r.free]));
    expect(free[fixture.model['activa-125']]).toBe(15);
    expect(free[fixture.model['himalayan-450']]).toBe(5);
  });

  it('rejects a window shorter than 4 hours with 422', async () => {
    const res = await request(app).get('/api/v1/availability').query(window(60, 3)).expect(422);
    expect(res.body.error.code).toBe('VALIDATION');
  });

  it('POST /quotes matches the shared pricing formula, one-way fee included', async () => {
    const w = window(60, 72);
    const body = { ...bookingBody('hunter-350', w), returnLocationId: fixture.locations[1] };
    const res = await request(app).post('/api/v1/quotes').send(body).expect(200);
    const expected = quote({ pricePerDayPaise: 119_900, depositPaise: 500_000, kmPerDay: 200 }, new Date(w.startAt), new Date(w.endAt), { oneWay: true });
    expect(res.body.data.payNowPaise).toBe(expected.payNowPaise);
    expect(res.body.data.feesInclGstPaise).toBe(40_000);
    expect(res.body.data.feesPaise).toBe(splitInclusiveGst(40_000).netPaise);
  });

  it('POST /investor/calculate gives the illustrative EMI', async () => {
    const res = await request(app).post('/api/v1/investor/calculate')
      .send({ principalPaise: 250_000_00, annualRatePct: 21, months: 18, structure: 'amortizing', startDate: '2026-11-01' })
      .expect(200);
    expect(Math.round(res.body.data.monthlyPaymentPaise / 100)).toBe(16_311);
    expect(res.body.data.schedule).toHaveLength(18);
  });

  it('unknown routes return a JSON 404', async () => {
    const res = await request(app).get('/api/v1/nope').expect(404);
    expect(res.body.error.code).toBe('NOT_FOUND');
  });
});

describe('auth', () => {
  it('signs up with phone and password, sets cookies and serves /me without the password hash', async () => {
    const agent = await loginAs('+919800000001');
    const me = await agent.get('/api/v1/me').expect(200);
    expect(me.body.data).toMatchObject({ phone: '+919800000001', role: 'customer' });
    expect(JSON.stringify(me.body)).not.toMatch(/scrypt|password/i);
    const [row] = await sequelize.query<any>(`SELECT password_hash FROM users WHERE phone = '+919800000001'`, { type: QueryTypes.SELECT });
    expect(row.password_hash).toMatch(/^scrypt\$32768\$8\$1\$/);
  });

  it('refuses a second sign-up, a wrong password, an unknown number and a short password', async () => {
    await loginAs('+919800000002');
    expect((await request(app).post('/api/v1/auth/register').send({ phone: '+919800000002', password: 'something-else' }).expect(409)).body.error.code).toBe('ALREADY_REGISTERED');
    expect((await request(app).post('/api/v1/auth/login').send({ phone: '+919800000002', password: 'wrong-password' }).expect(401)).body.error.code).toBe('LOGIN_FAILED');
    expect((await request(app).post('/api/v1/auth/login').send({ phone: '+919800000003', password: 'wrong-password' }).expect(401)).body.error.code).toBe('LOGIN_FAILED');
    await request(app).post('/api/v1/auth/register').send({ phone: '+919800000004', password: 'short' }).expect(422);
  });

  it('changing the password signs out the other devices', async () => {
    const phone = '+919800000005';
    const laptop = await loginAs(phone);
    const phoneApp = await loginAs(phone);
    await laptop.post('/api/v1/me/password').send({ currentPassword: 'not-it', newPassword: 'a-new-password' }).expect(400);
    await laptop.post('/api/v1/me/password').send({ currentPassword: TEST_PASSWORD, newPassword: 'a-new-password' }).expect(200);
    await laptop.get('/api/v1/me').expect(200);                   // this device got a fresh session
    await phoneApp.post('/api/v1/auth/refresh').expect(401);       // the other device's refresh token is revoked
    await request(app).post('/api/v1/auth/login').send({ phone, password: TEST_PASSWORD }).expect(401);
    await request(app).post('/api/v1/auth/login').send({ phone, password: 'a-new-password' }).expect(200);
    await sequelize.query(`UPDATE users SET password_hash = NULL WHERE phone = :phone`, { replacements: { phone } });
    expect((await request(app).post('/api/v1/auth/login').send({ phone, password: 'a-new-password' }).expect(401)).body.error.code).toBe('NO_PASSWORD');
  });

  it('protects /bookings', async () => {
    await request(app).get('/api/v1/bookings').expect(401);
  });
});

describe('booking engine', () => {
  it('requires an Idempotency-Key to create a booking', async () => {
    const agent = await loginAs('+919800000010');
    const res = await agent.post('/api/v1/bookings').send(bookingBody('activa-125', window(70))).expect(400);
    expect(res.body.error.code).toBe('IDEMPOTENCY_KEY_REQUIRED');
  });

  it('holds a vehicle for 15 minutes and returns a Razorpay order', async () => {
    const agent = await loginAs('+919800000011');
    const res = await agent.post('/api/v1/bookings').set('Idempotency-Key', newKey()).send(bookingBody('activa-125', window(71))).expect(201);
    const { booking, razorpayOrderId } = res.body.data;
    expect(booking.status).toBe('PENDING_PAYMENT');
    expect(booking.code).toMatch(/^VR-[A-Z2-9]{5}$/);
    expect(razorpayOrderId).toMatch(/^order_test_/);
    const holdMinutes = (new Date(booking.holdExpiresAt).getTime() - Date.now()) / 60_000;
    expect(holdMinutes).toBeGreaterThan(14);
    expect(holdMinutes).toBeLessThanOrEqual(15);

    const mine = await agent.get('/api/v1/bookings').expect(200);
    expect(mine.body.data.map((b: any) => b.id)).toContain(booking.id);
  });

  it('never double-books: 6 parallel requests for the one Himalayan at this hub give one hold and five conflicts', async () => {
    const agent = await loginAs('+919800000012');
    const w = window(80);
    const results = await Promise.all(Array.from({ length: 6 }, () =>
      agent.post('/api/v1/bookings').set('Idempotency-Key', newKey()).send(bookingBody('himalayan-450', w, fixture.soloHub))));
    const statuses = results.map((r) => r.status).sort();
    expect(statuses).toEqual([201, 409, 409, 409, 409, 409]);
    const conflict = results.find((r) => r.status === 409)!;
    expect(conflict.body.error.code).toBe('NO_AVAILABILITY');
    const vehicles = new Set(results.filter((r) => r.status === 201).map((r) => r.body.data.booking.id));
    expect(vehicles.size).toBe(1);

    const avail = await request(app).get('/api/v1/availability').query({ ...w, pickup: fixture.locations[0] }).expect(200);
    expect(avail.body.data.find((r: any) => r.model_id === fixture.model['himalayan-450']).free).toBe(5);
    const hub = await request(app).get('/api/v1/availability').query({ ...w, pickup: fixture.soloHub }).expect(200);
    expect(hub.body.data.find((r: any) => r.model_id === fixture.model['himalayan-450']).free).toBe(0);
  });

  it('the exclusion constraint rejects an overlapping row even when written directly', async () => {
    const [b] = await sequelize.query<any>(`SELECT * FROM bookings WHERE status = 'PENDING_PAYMENT' LIMIT 1`, { type: QueryTypes.SELECT });
    await expect(sequelize.query(
      `INSERT INTO bookings (code, user_id, vehicle_id, vehicle_model_id, pickup_location_id, return_location_id, start_at, end_at,
         billable_days, km_included, rental_paise, tax_paise, deposit_paise, total_paise)
       VALUES ('VR-DUPE1', :u, :v, :m, :l, :l, :s::timestamptz + interval '1 hour', :e, 1, 1, 1, 1, 1, 1)`,
      { replacements: { u: b.user_id, v: b.vehicle_id, m: b.vehicle_model_id, l: b.pickup_location_id, s: b.start_at, e: b.end_at } },
    )).rejects.toMatchObject({ parent: { code: '23P01' } });
  });

  it('cancels an unpaid hold', async () => {
    const agent = await loginAs('+919800000013');
    const created = await agent.post('/api/v1/bookings').set('Idempotency-Key', newKey()).send(bookingBody('scram-440', window(90))).expect(201);
    const res = await agent.post(`/api/v1/bookings/${created.body.data.booking.id}/cancel`).set('Idempotency-Key', newKey()).send({}).expect(200);
    expect(res.body.data.booking.status).toBe('CANCELLED');
    expect(res.body.data.refund).toBeNull();
  });

  it('expires holds that were not paid and frees the vehicle', async () => {
    const agent = await loginAs('+919800000014');
    const w = window(100);
    const created = await agent.post('/api/v1/bookings').set('Idempotency-Key', newKey()).send(bookingBody('scram-440', w)).expect(201);
    const id = created.body.data.booking.id;
    await sequelize.query(`UPDATE bookings SET hold_expires_at = now() - interval '1 minute' WHERE id = :id`, { replacements: { id } });

    await holdExpiry({ data: {} } as any); // the once-a-minute sweep

    const after = await agent.get(`/api/v1/bookings/${id}`).expect(200);
    expect(after.body.data.status).toBe('EXPIRED');
    const avail = await request(app).get('/api/v1/availability').query(w).expect(200);
    expect(avail.body.data.find((r: any) => r.model_id === fixture.model['scram-440']).free).toBe(5);
  });
});

describe('Razorpay webhook', () => {
  it('confirms the booking on payment.captured, once per event id', async () => {
    const agent = await loginAs('+919800000020');
    const created = await agent.post('/api/v1/bookings').set('Idempotency-Key', newKey()).send(bookingBody('hunter-350', window(110))).expect(201);
    const { booking, razorpayOrderId } = created.body.data;

    const event = { event: 'payment.captured', payload: { payment: { entity: { id: 'pay_test_1', order_id: razorpayOrderId, amount: booking.totalPaise, status: 'captured' } } } };
    const { raw, signature } = signWebhook(event);
    const eventId = `evt_${newKey()}`; // the seen-key outlives a test run, so ids must be unique per run
    const send = () => request(app).post('/api/v1/webhooks/razorpay')
      .set('Content-Type', 'application/json').set('X-Razorpay-Signature', signature).set('X-Razorpay-Event-Id', eventId).send(raw);

    await send().expect(200, { ok: true });
    const again = await send().expect(200);
    expect(again.body.duplicate).toBe(true);

    const after = await agent.get(`/api/v1/bookings/${booking.id}`).expect(200);
    expect(after.body.data.status).toBe('CONFIRMED');
    expect(after.body.data.holdExpiresAt).toBeNull();
    const [payment] = await sequelize.query<any>(`SELECT status, provider_payment_id FROM payments WHERE provider_order_id = :o`, { replacements: { o: razorpayOrderId }, type: QueryTypes.SELECT });
    expect(payment).toEqual({ status: 'CAPTURED', provider_payment_id: 'pay_test_1' });
  });

  it('rejects a bad signature', async () => {
    const res = await request(app).post('/api/v1/webhooks/razorpay')
      .set('Content-Type', 'application/json').set('X-Razorpay-Signature', 'deadbeef').send('{"event":"payment.captured"}').expect(400);
    expect(res.body.error.code).toBe('BAD_SIGNATURE');
  });
});

/** Books and confirms through a signed payment.captured webhook. */
async function confirmedBooking(phone: string, slug: string, w: { startAt: string; endAt: string }, hub?: string) {
  const agent = await loginAs(phone);
  const created = await agent.post('/api/v1/bookings').set('Idempotency-Key', newKey()).send(bookingBody(slug, w, hub)).expect(201);
  const { booking, razorpayOrderId } = created.body.data;
  await capture(razorpayOrderId, booking.totalPaise);
  return { agent, booking };
}

async function capture(orderId: string, amount: number) {
  const event = { event: 'payment.captured', payload: { payment: { entity: { id: `pay_${newKey()}`.slice(0, 40), order_id: orderId, amount, status: 'captured' } } } };
  const { raw, signature } = signWebhook(event);
  await request(app).post('/api/v1/webhooks/razorpay').set('Content-Type', 'application/json')
    .set('X-Razorpay-Signature', signature).set('X-Razorpay-Event-Id', `evt_${newKey()}`).send(raw).expect(200);
}

describe('changing a paid trip', () => {
  it('cancels more than 24 h ahead with the rental and deposit refunded in full', async () => {
    const { agent, booking } = await confirmedBooking('+919800000030', 'hunter-350', window(120));
    const preview = await agent.get(`/api/v1/bookings/${booking.id}/cancel`).expect(200);
    expect(preview.body.data.refund).toMatchObject({ pct: 100, refundPaise: booking.totalPaise, depositRefundPaise: booking.depositPaise });

    const res = await agent.post(`/api/v1/bookings/${booking.id}/cancel`).set('Idempotency-Key', newKey()).send({ reason: 'Plans changed' }).expect(200);
    expect(res.body.data.booking.status).toBe('CANCELLED');
    const refunds = await sequelize.query<any>(`SELECT amount_paise, status FROM payments WHERE booking_id = :id AND kind = 'REFUND'`, { replacements: { id: booking.id }, type: QueryTypes.SELECT });
    expect(refunds).toEqual([{ amount_paise: booking.totalPaise, status: 'REFUNDED' }]);
  });

  it('refunds half the rental within 24 h of pickup, and all of the deposit', async () => {
    const { agent, booking } = await confirmedBooking('+919800000031', 'scram-440', window(125));
    await sequelize.query(`UPDATE bookings SET start_at = now() + interval '6 hours', end_at = now() + interval '30 hours' WHERE id = :id`, { replacements: { id: booking.id } });
    const res = await agent.post(`/api/v1/bookings/${booking.id}/cancel`).set('Idempotency-Key', newKey()).send({}).expect(200);
    const rental = booking.totalPaise - booking.depositPaise;
    expect(res.body.data.refund).toMatchObject({ pct: 50, rentalRefundPaise: Math.round(rental / 2), refundPaise: Math.round(rental / 2) + booking.depositPaise });
  });

  it('extends after the difference is paid, re-pricing the whole trip', async () => {
    const w = window(130, 72);
    const { agent, booking } = await confirmedBooking('+919800000032', 'hunter-350', w);
    const endAt = new Date(new Date(w.endAt).getTime() + 2 * 86_400_000).toISOString();

    const preview = await agent.get(`/api/v1/bookings/${booking.id}/extend`).query({ endAt }).expect(200);
    const expected = quote({ pricePerDayPaise: 119_900, depositPaise: 500_000, kmPerDay: 200 }, new Date(w.startAt), new Date(endAt));
    expect(preview.body.data).toMatchObject({ available: true, payPaise: expected.payNowPaise - booking.totalPaise });

    const res = await agent.post(`/api/v1/bookings/${booking.id}/extend`).set('Idempotency-Key', newKey()).send({ endAt }).expect(201);
    expect(res.body.data.booking.endAt).toBe(w.endAt); // unchanged until paid
    await capture(res.body.data.razorpayOrderId, res.body.data.payPaise);

    const after = await agent.get(`/api/v1/bookings/${booking.id}`).expect(200);
    expect(after.body.data).toMatchObject({ endAt, billableDays: 5, totalPaise: expected.payNowPaise, kmIncluded: expected.kmIncluded });
  });

  it('refuses an extension that overlaps the next booking of the same bike', async () => {
    const w = window(140, 48);
    const { agent, booking } = await confirmedBooking('+919800000033', 'himalayan-450', w);
    const vehicle = await sequelize.query<any>(`SELECT vehicle_id FROM bookings WHERE id = :id`, { replacements: { id: booking.id }, type: QueryTypes.SELECT });
    await sequelize.query(
      `INSERT INTO bookings (code, user_id, vehicle_id, vehicle_model_id, pickup_location_id, return_location_id, start_at, end_at,
         status, billable_days, km_included, rental_paise, tax_paise, deposit_paise, total_paise)
       SELECT 'VR-NEXT1', user_id, vehicle_id, vehicle_model_id, pickup_location_id, return_location_id, end_at, end_at + interval '1 day',
         'CONFIRMED', 1, 1, 1, 1, 1, 1 FROM bookings WHERE id = :id`, { replacements: { id: booking.id } });
    const endAt = new Date(new Date(w.endAt).getTime() + 86_400_000).toISOString();
    const preview = await agent.get(`/api/v1/bookings/${booking.id}/extend`).query({ endAt }).expect(200);
    expect(preview.body.data.available).toBe(false);
    const res = await agent.post(`/api/v1/bookings/${booking.id}/extend`).set('Idempotency-Key', newKey()).send({ endAt }).expect(409);
    expect(res.body.error.code).toBe('NO_AVAILABILITY');
    expect(vehicle[0].vehicle_id).toBeTruthy();
  });
});

describe('profile', () => {
  it('PATCH /me updates the name and email', async () => {
    const agent = await loginAs('+919800000040');
    const res = await agent.patch('/api/v1/me').send({ fullName: 'Asha Rawat', email: 'asha@example.com' }).expect(200);
    expect(res.body.data).toMatchObject({ fullName: 'Asha Rawat', email: 'asha@example.com' });
    await agent.patch('/api/v1/me').send({ email: 'not-an-email' }).expect(422);
  });
});

async function staffAgent(phone: string) {
  await loginAs(phone);
  await sequelize.query(`UPDATE users SET role = 'staff' WHERE phone = :phone`, { replacements: { phone } });
  return loginAs(phone); // a new token carries the staff role
}

const SIGNATURE = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
const CHECKIN = {
  fullName: 'Meera Sharma', whatsappPhone: '+919812345600', permanentAddress: '14 Rajpur Road, Dehradun 248001',
  emergencyContact: { name: 'Ravi Sharma', phone: '+919812345678', relationship: 'Family' },
  arrivingFrom: 'Delhi', stay: { type: 'DORM_HUB', roomNo: '204' }, destination: 'Mussoorie',
};
const PICKUP = { odometerKm: 1055, fuelLevel: 75, helmetsIssued: 2, papers: ['RC', 'INSURANCE', 'PUC'], licenceChecked: true };

/** Check-in, desk readings and the confirmed WhatsApp video: everything before the rider signs. */
async function readyToSign(agent: Awaited<ReturnType<typeof loginAs>>, staff: Awaited<ReturnType<typeof loginAs>>, bookingId: string, odometerKm = 1055) {
  await agent.put(`/api/v1/bookings/${bookingId}/checkin`).send(CHECKIN).expect(200);
  await staff.post(`/api/v1/admin/bookings/${bookingId}/handover`).send({ ...PICKUP, odometerKm }).expect(201);
  await staff.post(`/api/v1/admin/bookings/${bookingId}/condition-video`).send({ handoverType: 'PICKUP', action: 'CONFIRM' }).expect(200);
}
const sign = { acceptedTerms: true, password: TEST_PASSWORD };

describe('pickup and return', () => {
  it('runs a trip from check-in, WhatsApp video and digital signature to deposit refund, with the invoice and a review', async () => {
    const w = window(150, 72); // Hunter 350, 3 days: 600 km included, ₹6/km after
    const { agent, booking } = await confirmedBooking('+919800000050', 'hunter-350', w);
    const staff = await staffAgent('+919800000051');

    await agent.post(`/api/v1/bookings/${booking.id}/start`).send({}).expect(422);
    expect((await agent.post(`/api/v1/bookings/${booking.id}/start`).send(sign).expect(409)).body.error.code).toBe('NO_HANDOVER');

    // The desk can't hand over before check-in; the rider checks in on the web.
    expect((await staff.post(`/api/v1/admin/bookings/${booking.id}/handover`).send(PICKUP).expect(409)).body.error.code).toBe('CHECKIN_INCOMPLETE');
    const prefill = (await agent.get(`/api/v1/bookings/${booking.id}/checkin`).expect(200)).body.data;
    expect(prefill).toMatchObject({ details: null, missing: ['DETAILS'], prefill: { whatsappPhone: '+919800000050' } });
    await agent.put(`/api/v1/bookings/${booking.id}/checkin`).send({ ...CHECKIN, stay: { type: 'DORM_HUB', roomNo: '' } }).expect(422);
    const checkin = (await agent.put(`/api/v1/bookings/${booking.id}/checkin`).send(CHECKIN).expect(200)).body.data;
    expect(checkin.details).toMatchObject({ stay: { type: 'DORM_HUB', roomNo: '204' }, completedVia: 'RIDER' });
    expect((await agent.get('/api/v1/me/rider-profile').expect(200)).body.data.emergencyContact.name).toBe('Ravi Sharma');

    await agent.post(`/api/v1/admin/bookings/${booking.id}/handover`).send(PICKUP).expect(403);
    // The video can't be checked before the bike is allotted.
    expect((await staff.post(`/api/v1/admin/bookings/${booking.id}/condition-video`).send({ handoverType: 'PICKUP', action: 'CONFIRM' }).expect(409)).body.error.code).toBe('NO_HANDOVER');
    await staff.post(`/api/v1/admin/bookings/${booking.id}/handover`).send({ ...PICKUP, damageNotes: 'Small scratch on the left side panel' }).expect(201);

    const seen = (await agent.get(`/api/v1/bookings/${booking.id}/handover`).expect(200)).body.data;
    expect(seen.pickup).toMatchObject({ odometerKm: 1055, helmets: 2, papers: ['RC', 'INSURANCE', 'PUC'], signedAt: null, photos: [] });
    expect(seen.video.pickup.status).toBe('WAITING');
    expect(seen.readiness).toMatchObject({ checkin: 'DONE', documents: 'VERIFIED', handover: 'RECORDED', video: 'WAITING', signature: 'WAITING' });

    await agent.post(`/api/v1/bookings/${booking.id}/handover/report`).send({ note: 'Dent on the rear mudguard' }).expect(200);
    expect((await agent.post(`/api/v1/bookings/${booking.id}/start`).send(sign).expect(409)).body.error.code).toBe('VIDEO_NOT_CONFIRMED');
    await staff.post(`/api/v1/admin/bookings/${booking.id}/condition-video`).send({ handoverType: 'PICKUP', action: 'RESEND' }).expect(422);
    await staff.post(`/api/v1/admin/bookings/${booking.id}/condition-video`).send({ handoverType: 'PICKUP', action: 'RESEND', note: 'Number plate not visible' }).expect(200);
    expect((await agent.get(`/api/v1/bookings/${booking.id}/handover`)).body.data.video.pickup).toMatchObject({ status: 'RESEND', note: 'Number plate not visible' });
    await staff.post(`/api/v1/admin/bookings/${booking.id}/condition-video`).send({ handoverType: 'PICKUP', action: 'CONFIRM' }).expect(200);
    expect((await agent.get(`/api/v1/bookings/${booking.id}/handover`)).body.data.video.pickup).toMatchObject({ status: 'CONFIRMED', note: null });

    expect((await agent.post(`/api/v1/bookings/${booking.id}/start`).send({ ...sign, password: 'wrong-password' }).expect(422)).body.error.code).toBe('WRONG_PASSWORD');
    const started = await agent.post(`/api/v1/bookings/${booking.id}/start`).set('User-Agent', 'test-browser').send(sign).expect(200);
    expect(started.body.data.status).toBe('ONGOING');
    const [signed] = await sequelize.query<any>(`SELECT signed_method, signed_on, signed_phone, signed_user_agent, slip_file_key FROM handovers WHERE booking_id = :id AND type = 'PICKUP'`, { replacements: { id: booking.id }, type: QueryTypes.SELECT });
    expect(signed).toMatchObject({ signed_method: 'PASSWORD', signed_on: 'RIDER_DEVICE', signed_phone: '+919800000050', signed_user_agent: 'test-browser', slip_file_key: `slips/${booking.id}/signed.pdf` });

    // The return needs the return video too. 657 km ridden, on time: 57 km × ₹6 = ₹342 incl. GST from the ₹5,000 deposit.
    const back = { odometerKm: 1712, returnedAt: w.endAt, helmetsReturned: 2, papersReturned: true, refundMethod: 'UPI' };
    expect((await staff.post(`/api/v1/admin/bookings/${booking.id}/return`).set('Idempotency-Key', newKey()).send(back).expect(409)).body.error.code).toBe('VIDEO_NOT_CONFIRMED');
    await staff.post(`/api/v1/admin/bookings/${booking.id}/condition-video`).send({ handoverType: 'RETURN', action: 'STAFF_RECORDED' }).expect(200);
    const ret = await staff.post(`/api/v1/admin/bookings/${booking.id}/return`).set('Idempotency-Key', newKey()).send(back).expect(201);
    expect(ret.body.data.charges).toMatchObject({ kmRidden: 657, extraKm: 57, extraKmPaise: 28_983, taxPaise: 5_217, lateFeePaise: 0, helmetsPaise: 0, papersPaise: 0, refundPaise: 465_800 });
    expect(ret.body.data.booking.status).toBe('DEPOSIT_SETTLED');
    // Paid online, but the deposit is handed back at the desk: recorded once, and never sent through Razorpay.
    const refunds = await sequelize.query<any>(`SELECT status, amount_paise::int AS paise, provider_payment_id AS pid, raw FROM payments WHERE booking_id = :id AND kind = 'REFUND'`, { replacements: { id: booking.id }, type: QueryTypes.SELECT });
    expect(refunds).toEqual([{ status: 'REFUNDED', paise: 465_800, pid: `desk_deposit_${booking.id}`, raw: expect.objectContaining({ reason: 'deposit', desk: expect.objectContaining({ method: 'UPI' }) }) }]);
    expect((await agent.get('/api/v1/me/payments').expect(200)).body.data.lines[0]).toMatchObject({ kind: 'REFUND', atDesk: true, pending: false, note: 'Deposit refund · given back at the desk (UPI)' });

    const inv = await agent.get(`/api/v1/bookings/${booking.id}/invoice`).expect(200);
    expect(inv.body.data.final).toBe(true);
    expect(inv.body.data.totalPaise).toBe(booking.totalPaise - booking.depositPaise + 34_200);
    expect(inv.body.data.cgstPaise + inv.body.data.sgstPaise).toBe(booking.taxPaise + 5_217);

    await agent.put(`/api/v1/bookings/${booking.id}/review`).send({ rating: 5, tags: ['Clean bike'], comment: 'Smooth pickup' }).expect(200);
    const review = await agent.get(`/api/v1/bookings/${booking.id}/review`).expect(200);
    expect(review.body.data).toMatchObject({ rating: 5, tags: ['Clean bike'] });
  });

  it('takes an uploaded condition video, lets only staff watch and download it, and deletes it after 10 days', async () => {
    const { agent, booking } = await confirmedBooking('+919800000056', 'activa-125', window(170, 24));
    const staff = await staffAgent('+919800000057');
    const stranger = await loginAs('+919800000058');
    const url = `/api/v1/bookings/${booking.id}/condition-video/pickup`;
    const links = `/api/v1/admin/bookings/${booking.id}/condition-video/pickup`;
    const put = (who: typeof agent, body: Buffer, type = 'video/mp4') => who.put(url).set('Content-Type', type).send(body);
    const first = Buffer.alloc(12 * 1024 * 1024, 1); // over the 10 MB document limit
    const second = Buffer.from('0123456789');

    await agent.put(`/api/v1/bookings/${booking.id}/checkin`).send(CHECKIN).expect(200);
    expect((await put(agent, second).expect(409)).body.error.code).toBe('NO_HANDOVER');
    await staff.post(`/api/v1/admin/bookings/${booking.id}/handover`).send({ ...PICKUP, odometerKm: 300 }).expect(201);

    await put(stranger, second).expect(404);
    await put(agent, second, 'text/html').expect(415);
    await staff.get(links).expect(404);
    const up = (await put(agent, first).expect(201)).body.data.video.pickup;
    expect(up).toMatchObject({ status: 'WAITING', confirmedAt: null, file: { sizeBytes: first.length, available: true } });
    expect(new Date(up.file.deletesAt).getTime() - new Date(up.file.uploadedAt).getTime()).toBe(10 * 86_400_000);
    // An upload alone does not let the rider sign.
    expect((await agent.post(`/api/v1/bookings/${booking.id}/start`).send(sign).expect(409)).body.error.code).toBe('VIDEO_NOT_CONFIRMED');

    await agent.get(links).expect(403);
    const path = (u: string) => u.slice(u.indexOf('/api/v1'));
    const old = (await staff.get(links).expect(200)).body.data;
    await staff.post(`/api/v1/admin/bookings/${booking.id}/condition-video`).send({ handoverType: 'PICKUP', action: 'RESEND', note: 'Too dark' }).expect(200);
    await put(agent, second, 'video/quicktime').expect(201); // replaces the first one
    await request(app).get(path(old.watchUrl)).expect(404);

    // Staff had the first video on screen when the second one arrived: they must look at the new one.
    expect((await staff.post(`/api/v1/admin/bookings/${booking.id}/condition-video`).send({ handoverType: 'PICKUP', action: 'CONFIRM', uploadedAt: up.file.uploadedAt }).expect(409)).body.error.code).toBe('VIDEO_REPLACED');

    const { watchUrl, downloadUrl } = (await staff.get(links).expect(200)).body.data;
    const part = await request(app).get(path(watchUrl)).set('Range', 'bytes=2-4').expect(206);
    expect(part.headers).toMatchObject({ 'content-type': 'video/quicktime', 'content-range': 'bytes 2-4/10' });
    expect(Buffer.from(part.body).toString()).toBe('234');
    const dl = await request(app).get(path(downloadUrl)).expect(200);
    expect(dl.headers['content-disposition']).toMatch(new RegExp(`^attachment; filename="?${booking.code}-pickup-[A-Z0-9]+\\.mov"?$`));
    await request(app).get(path(watchUrl).replace(/sig=.{4}/, 'sig=0000')).expect(403);

    await staff.post(`/api/v1/admin/bookings/${booking.id}/condition-video`).send({ handoverType: 'PICKUP', action: 'CONFIRM' }).expect(200);
    expect((await put(agent, second).expect(409)).body.error.code).toBe('VIDEO_ALREADY_CHECKED');
    await staff.get(links).expect(200); // still there after the check

    const age = (interval: string) => sequelize.query(`UPDATE condition_videos SET uploaded_at = now() - interval '${interval}' WHERE booking_id = :id`, { replacements: { id: booking.id } });
    await age('9 days 23 hours');
    await videoCleanup();
    await staff.get(links).expect(200);
    await age('10 days 1 minute');
    expect((await videoCleanup()).deleted).toBe(1);
    await request(app).get(path(watchUrl)).expect(404);
    expect((await staff.get(links).expect(404)).body.error.message).toMatch(/deleted 10 days/);
    expect((await agent.get(`/api/v1/bookings/${booking.id}/handover`)).body.data.video.pickup).toMatchObject({ status: 'CONFIRMED', file: { available: false } });
    await agent.post(`/api/v1/bookings/${booking.id}/start`).send(sign).expect(200); // the check still counts
  });

  it('charges a late return by the slip: ₹150 after 9:00 PM, ₹1,000 for a helmet not returned and the papers amount set at the desk', async () => {
    const w = window(160, 24); // due back at 09:00 IST
    const { agent, booking } = await confirmedBooking('+919800000052', 'activa-125', w);
    const staff = await staffAgent('+919800000053');
    await readyToSign(agent, staff, booking.id, 100);
    await agent.post(`/api/v1/bookings/${booking.id}/start`).send(sign).expect(200);
    await staff.post(`/api/v1/admin/bookings/${booking.id}/condition-video`).send({ handoverType: 'RETURN', action: 'CONFIRM' }).expect(200);
    const returnedAt = new Date(new Date(w.endAt).getTime() + 12.5 * 3_600_000).toISOString(); // 21:30 IST, same day
    const ret = await staff.post(`/api/v1/admin/bookings/${booking.id}/return`).set('Idempotency-Key', newKey())
      .send({ odometerKm: 150, returnedAt, helmetsReturned: 1, papersReturned: false, papersChargePaise: 400_000 }).expect(201);
    expect(ret.body.data.charges).toMatchObject({ lateDays: 0, lateAfterCutoff: true, lateFeePaise: splitInclusiveGst(15_000).netPaise, helmetsMissing: 1, helmetsPaise: 100_000, papersPaise: 400_000, extraKm: 0 });
  });

  it('lets a rider without a phone sign on the desk device with their own password', async () => {
    const { agent, booking } = await confirmedBooking('+919800000054', 'activa-125', window(162, 24));
    const staff = await staffAgent('+919800000055');
    await readyToSign(agent, staff, booking.id, 200);
    await staff.post(`/api/v1/admin/bookings/${booking.id}/sign`).send({ acceptedTerms: true, password: 'not-it' }).expect(422);
    expect((await staff.post(`/api/v1/admin/bookings/${booking.id}/sign`).send({ acceptedTerms: true, password: TEST_PASSWORD }).expect(200)).body.data.status).toBe('ONGOING');
    const [h] = await sequelize.query<any>(`SELECT signed_on FROM handovers WHERE booking_id = :id AND type = 'PICKUP'`, { replacements: { id: booking.id }, type: QueryTypes.SELECT });
    expect(h.signed_on).toBe('STAFF_DEVICE');
  });

  it('still accepts the drawn signature from app 1.1.0 once the video is confirmed', async () => {
    const { agent, booking } = await confirmedBooking('+919800000056', 'activa-125', window(164, 24));
    const staff = await staffAgent('+919800000057');
    await readyToSign(agent, staff, booking.id, 300);
    const app = { signaturePng: SIGNATURE, acceptedTerms: true, conditionConfirmed: true, emergencyContact: { name: 'Asha Rawat', phone: '+919812345670', relationship: 'Family' } };
    await agent.post(`/api/v1/bookings/${booking.id}/start`).send(app).expect(200);
    const [h] = await sequelize.query<any>(`SELECT signed_method FROM handovers WHERE booking_id = :id AND type = 'PICKUP'`, { replacements: { id: booking.id }, type: QueryTypes.SELECT });
    expect(h.signed_method).toBe('APP_DRAWN');
  });
});

describe('team', () => {
  it('lets an admin give and take back-office access by mobile number, never to an unknown number or the last admin', async () => {
    const admin = await adminAgent('+919800000182');
    const staffOnly = await staffAgent('+919800000183');
    await staffOnly.get('/api/v1/admin/team').expect(403);
    await admin.post('/api/v1/admin/team').send({ phone: '+919800000189', role: 'staff' }).expect(404);

    const person = await loginAs('+919800000184');
    await person.get('/api/v1/admin/dashboard').expect(403);
    const added = (await admin.post('/api/v1/admin/team').send({ phone: '+919800000184', role: 'staff' }).expect(201)).body.data;
    expect(added).toMatchObject({ phone: '+919800000184', role: 'staff' });
    await person.get('/api/v1/admin/dashboard').expect(200); // at once, no new login
    expect((await admin.get('/api/v1/admin/team').expect(200)).body.data.map((m: any) => m.phone)).toContain('+919800000184');

    await admin.delete(`/api/v1/admin/team/${added.id}`).expect(204);
    await person.get('/api/v1/admin/dashboard').expect(403);
    const me = (await admin.get('/api/v1/me').expect(200)).body.data;
    expect((await admin.delete(`/api/v1/admin/team/${me.id}`).expect(409)).body.error.code).toBe('OWN_ROLE');
    const audit = await sequelize.query<any>(`SELECT action FROM audit_logs WHERE entity_id = :id ORDER BY created_at`, { replacements: { id: added.id }, type: QueryTypes.SELECT });
    expect(audit.map((a: any) => a.action)).toEqual(['team.add', 'team.remove']);
  });
});

describe('documents before booking', () => {
  it('holds a bike only with a licence and an ID proof on file, and not with a rejected one', async () => {
    const agent = await loginAs('+919800000180', { documents: false });
    const staff = await staffAgent('+919800000181');
    const w = window(170, 24);
    const hold = () => agent.post('/api/v1/bookings').set('Idempotency-Key', newKey()).send(bookingBody('activa-125', w));
    const none = await hold().expect(409);
    expect(none.body.error).toMatchObject({ code: 'DOCUMENTS_REQUIRED', details: { missing: ['DL', 'ID'] } });

    const upload = async (type: string, number: string) => {
      const p = await agent.post('/api/v1/kyc/documents/presign').send({ type, contentType: 'image/jpeg' }).expect(200);
      return (await agent.post('/api/v1/kyc/documents').send({ type, number, fileKey: p.body.data.fileKey }).expect(201)).body.data.id;
    };
    const dl = await upload('DL', 'UK07 20190012345');
    expect((await hold().expect(409)).body.error.details).toEqual({ missing: ['ID'] });
    await upload('AADHAAR', '2345 6789 4823');
    await staff.patch(`/api/v1/admin/kyc/${dl}`).send({ status: 'REJECTED', note: 'Photo blurry' }).expect(200);
    expect((await hold().expect(409)).body.error.details).toEqual({ missing: ['DL'] });
    await upload('DL', 'UK07 20190012345');
    await hold().expect(201);
  });
});

describe('KYC documents', () => {
  it('uploads through a signed URL, keeps only the last 4 digits and lets staff verify', async () => {
    const agent = await loginAs('+919800000060');
    const presigned = await agent.post('/api/v1/kyc/documents/presign').send({ type: 'AADHAAR', contentType: 'image/jpeg' }).expect(200);
    const { uploadUrl, fileKey } = presigned.body.data;
    const path = new URL(uploadUrl).pathname + new URL(uploadUrl).search;
    await request(app).put(path).set('Content-Type', 'image/jpeg').send(Buffer.from('fake-jpeg')).expect(200);
    await request(app).put(path.replace(/sig=[^&]+/, 'sig=00')).set('Content-Type', 'image/jpeg').send(Buffer.from('x')).expect(403);

    await agent.post('/api/v1/kyc/documents').send({ type: 'AADHAAR', number: '2345 6789 4823', fileKey: 'kyc/someone-else/x.jpg' }).expect(422);
    await agent.post('/api/v1/kyc/documents').send({ type: 'AADHAAR', number: '2345 6789 4824', fileKey }).expect(422); // checksum
    const doc = await agent.post('/api/v1/kyc/documents').send({ type: 'AADHAAR', number: '2345 6789 4823', fileKey }).expect(201);
    expect(doc.body.data).toMatchObject({ numberMasked: '••••4823', number: null, status: 'PENDING' });
    const stored = await sequelize.query<any>(`SELECT number_masked, number FROM customer_documents WHERE id = :id`, { replacements: { id: doc.body.data.id }, type: QueryTypes.SELECT });
    expect(stored[0]).toEqual({ number_masked: '••••4823', number: null }); // the full Aadhaar number is never stored

    const dlFile = (await agent.post('/api/v1/kyc/documents/presign').send({ type: 'DL', contentType: 'image/jpeg' }).expect(200)).body.data.fileKey;
    const dl = await agent.post('/api/v1/kyc/documents').send({ type: 'DL', number: 'UK07 20190012345', fileKey: dlFile }).expect(201);
    expect(dl.body.data).toMatchObject({ numberMasked: '••••2345', number: 'UK0720190012345' });

    const staff = await staffAgent('+919800000061');
    const link = await staff.get(`/api/v1/admin/kyc/${doc.body.data.id}/file`).expect(200);
    const file = await request(app).get(new URL(link.body.data.url).pathname + new URL(link.body.data.url).search).expect(200);
    expect(file.body.toString()).toBe('fake-jpeg');
    await staff.patch(`/api/v1/admin/kyc/${doc.body.data.id}`).send({ status: 'VERIFIED' }).expect(200);

    const mine = await agent.get('/api/v1/kyc/documents').expect(200);
    expect(mine.body.data.find((d: any) => d.type === 'AADHAAR').status).toBe('VERIFIED');
    const audit = await sequelize.query<any>(`SELECT action FROM audit_logs WHERE entity_id = :id`, { replacements: { id: doc.body.data.id }, type: QueryTypes.SELECT });
    expect(audit).toEqual([{ action: 'kyc.verified' }]);
  });
});

async function adminAgent(phone: string) {
  await loginAs(phone);
  await sequelize.query(`UPDATE users SET role = 'admin' WHERE phone = :phone`, { replacements: { phone } });
  return loginAs(phone);
}

describe('admin console', () => {
  it('adds a vehicle, logs maintenance and takes it out of service', async () => {
    const admin = await adminAgent('+919800000070');
    const v = await admin.post('/api/v1/admin/vehicles').send({ vehicleModelId: fixture.model['scram-440'], registrationNo: 'uk07 ab 9001', homeLocationId: fixture.locations[0], odometerKm: 120 }).expect(201);
    expect(v.body.data).toMatchObject({ registrationNo: 'UK07 AB 9001', status: 'ACTIVE' });
    await admin.post('/api/v1/admin/vehicles').send({ vehicleModelId: fixture.model['scram-440'], registrationNo: 'UK07 AB 9001', homeLocationId: fixture.locations[0] }).expect(409);

    const m = await admin.post(`/api/v1/admin/vehicles/${v.body.data.id}/maintenance`).send({ type: 'SERVICE', odometerKm: 500, costPaise: 150_000, performedOn: '2026-10-10' }).expect(201);
    expect(m.body.data).toMatchObject({ odometerKm: 500 });
    expect(m.body.data.maintenance[0]).toMatchObject({ type: 'SERVICE', costPaise: 150_000 });

    const d = await admin.post(`/api/v1/admin/vehicles/${v.body.data.id}/documents`).send({ type: 'PUC', number: 'PUC-123', expiresOn: new Date(Date.now() + 10 * 86_400_000).toISOString().slice(0, 10) }).expect(201);
    expect(d.body.data.docAlert).toBe(true);

    const s = await admin.patch(`/api/v1/admin/vehicles/${v.body.data.id}/status`).send({ status: 'MAINT', reason: 'Brake pads' }).expect(200);
    expect(s.body.data.status).toBe('MAINT');
    const customer = await loginAs('+919800000071');
    await customer.get('/api/v1/admin/vehicles').expect(403);
  });

  it('shows the calendar, dashboard and reports', async () => {
    const w = window(170, 48);
    const { booking } = await confirmedBooking('+919800000072', 'activa-125', w);
    const admin = await adminAgent('+919800000073');
    const cal = await admin.get('/api/v1/admin/bookings').query({ from: w.startAt, to: w.endAt }).expect(200);
    const row = cal.body.data.find((b: any) => b.id === booking.id);
    expect(row).toMatchObject({ code: booking.code, customer: { phone: '+919800000072' }, model: { slug: 'activa-125' } });
    await admin.get('/api/v1/admin/bookings').query({ from: w.startAt, to: new Date(Date.now() + 400 * 86_400_000).toISOString() }).expect(422);

    const detail = await admin.get(`/api/v1/admin/bookings/${booking.id}`).expect(200);
    expect(detail.body.data.payments[0]).toMatchObject({ kind: 'RENTAL', status: 'CAPTURED' });

    const dash = await admin.get('/api/v1/admin/dashboard').expect(200);
    expect(dash.body.data.fleet.total).toBeGreaterThan(0);

    const month = new Date(new Date(w.startAt).getTime() + 5.5 * 3_600_000).toISOString().slice(0, 7);
    const pnl = await admin.get('/api/v1/admin/reports/pnl').query({ month }).expect(200);
    expect(pnl.body.data.current.rentalRevenuePaise).toBeGreaterThanOrEqual(booking.rentalPaise - booking.discountPaise);
    expect(pnl.body.data.current.gatewayFeesPaise).toBeNull();
    const csv = await admin.get('/api/v1/admin/reports/pnl.csv').query({ month }).expect(200);
    expect(csv.text.split('\n')[0]).toContain(month);

    const util = await admin.get('/api/v1/admin/reports/utilisation').query({ from: w.startAt, to: w.endAt }).expect(200);
    const unit = util.body.data.vehicles.find((v: any) => v.pct === 100 && v.model === 'Honda Activa 125');
    expect(unit).toBeTruthy();
  });

  it('creates coupons that the quote and booking honour, and counts uses', async () => {
    const admin = await adminAgent('+919800000074');
    await admin.post('/api/v1/admin/coupons').send({ code: 'hills12', percentOff: 12, maxUses: 2 }).expect(201);
    await admin.post('/api/v1/admin/coupons').send({ code: 'HILLS12', percentOff: 12 }).expect(409);
    const agent = await loginAs('+919800000075');
    const w = window(180, 72);
    const created = await agent.post('/api/v1/bookings').set('Idempotency-Key', newKey()).send({ ...bookingBody('hunter-350', w), couponCode: 'HILLS12' }).expect(201);
    const expected = quote({ pricePerDayPaise: 119_900, depositPaise: 500_000, kmPerDay: 200 }, new Date(w.startAt), new Date(w.endAt), { couponPct: 12 });
    expect(created.body.data.booking.totalPaise).toBe(expected.payNowPaise);
    await capture(created.body.data.razorpayOrderId, created.body.data.booking.totalPaise);
    const list = await admin.get('/api/v1/admin/coupons').expect(200);
    expect(list.body.data.find((c: any) => c.code === 'HILLS12').used).toBe(1);
  });
});

describe('Valley Ride Capital (Phase 4)', () => {
  it('records an investment, reconciles a repayment and serves the investor portal and statement', async () => {
    const admin = await adminAgent('+919800000080');
    const inv = await admin.post('/api/v1/admin/investors').send({ phone: '+919800000081', fullName: 'Rohit Negi', pan: 'ABCDE1234F' }).expect(201);
    expect(inv.body.data.panMasked).toBe('••••••234F');
    const created = await admin.post('/api/v1/admin/investments').set('Idempotency-Key', newKey())
      .send({ investorId: inv.body.data.id, principalPaise: 250_000_00, annualRatePct: 21, tenureMonths: 18, structure: 'amortizing', startDate: '2026-11-01' }).expect(201);

    const dues = await admin.get('/api/v1/admin/repayments').query({ month: '2026-12' }).expect(200);
    const first = dues.body.data.find((d: any) => d.investmentId === created.body.data.id);
    expect(Math.round(first.paymentPaise / 100)).toBe(16_311);
    await admin.post(`/api/v1/admin/repayments/${first.id}/mark-paid`).set('Idempotency-Key', newKey()).send({ txnRef: 'UTR8812' }).expect(200);
    await admin.post(`/api/v1/admin/repayments/${first.id}/mark-paid`).set('Idempotency-Key', newKey()).send({ txnRef: 'UTR8812' }).expect(409);

    expect(inv.body.data.temporaryPassword).toMatch(/^[A-Za-z2-9]{10}$/); // a new person has no password yet
    const investor = await loginWith('+919800000081', inv.body.data.temporaryPassword);
    const mine = await investor.get('/api/v1/investor/investments').expect(200);
    expect(mine.body.data[0]).toMatchObject({ paidCount: 1, tenureMonths: 18 });
    expect(mine.body.data[0].ref).toMatch(/^VRC-\d{4}$/);
    const schedule = await investor.get(`/api/v1/investor/investments/${created.body.data.id}/schedule`).expect(200);
    expect(schedule.body.data.schedule).toHaveLength(18);
    const pdf = await investor.get(`/api/v1/investor/statements/${created.body.data.id}.pdf`).buffer(true).parse((res, cb) => {
      const chunks: Buffer[] = []; res.on('data', (c: Buffer) => chunks.push(c)); res.on('end', () => cb(null, Buffer.concat(chunks)));
    }).expect(200);
    expect(pdf.headers['content-type']).toBe('application/pdf');
    expect((pdf.body as Buffer).subarray(0, 5).toString()).toBe('%PDF-');

    const stranger = await loginAs('+919800000082');
    await stranger.get('/api/v1/investor/investments').expect(403);
  });
});

describe('logout', () => {
  it('revokes the refresh token and clears the cookies', async () => {
    const agent = await loginAs('+919800000090');
    const out = await agent.post('/api/v1/auth/logout').send({}).expect(200);
    expect(String(out.headers['set-cookie'])).toContain('vr_refresh=;');
    await agent.post('/api/v1/auth/refresh').send({}).expect(401);
  });
});

describe('coupon on a held booking', () => {
  it('re-prices the hold and issues a new order for the new amount', async () => {
    const admin = await adminAgent('+919800000095');
    await admin.post('/api/v1/admin/coupons').send({ code: 'WEB10', percentOff: 10 }).expect(201);
    const agent = await loginAs('+919800000096');
    const w = window(190, 72);
    const created = await agent.post('/api/v1/bookings').set('Idempotency-Key', newKey()).send(bookingBody('hunter-350', w)).expect(201);
    const { booking, razorpayOrderId } = created.body.data;
    await agent.post(`/api/v1/bookings/${booking.id}/coupon`).set('Idempotency-Key', newKey()).send({ code: 'NOPE' }).expect(422);
    const res = await agent.post(`/api/v1/bookings/${booking.id}/coupon`).set('Idempotency-Key', newKey()).send({ code: 'web10' }).expect(200);
    const expected = quote({ pricePerDayPaise: 119_900, depositPaise: 500_000, kmPerDay: 200 }, new Date(w.startAt), new Date(w.endAt), { couponPct: 10 });
    expect(res.body.data.booking).toMatchObject({ couponCode: 'WEB10', totalPaise: expected.payNowPaise });
    expect(res.body.data.razorpayOrderId).not.toBe(razorpayOrderId);
    const detail = await agent.get(`/api/v1/bookings/${booking.id}`).expect(200);
    expect(detail.body.data.pendingOrderId).toBe(res.body.data.razorpayOrderId);
  });
});

describe('investor onboarding', () => {
  it('stores only masked PAN and bank details', async () => {
    const admin = await adminAgent('+919800000097');
    const created = await admin.post('/api/v1/admin/investors').send({ phone: '+919800000098', fullName: 'Kavya Bisht' }).expect(201);
    const inv = await loginWith('+919800000098', created.body.data.temporaryPassword);
    const res = await inv.patch('/api/v1/investor/profile').send({ pan: 'abcde9876f', bank: { holder: 'Kavya Bisht', ifsc: 'sbin0001234', accountNumber: '123456789012' } }).expect(200);
    expect(res.body.data).toMatchObject({ panMasked: '••••••876F', bankAccountRef: 'Kavya Bisht · SBIN0001234 · ••••9012', kycStatus: 'PENDING' });
    const raw = await sequelize.query<any>(`SELECT pan_masked, bank_account_ref FROM investors i JOIN users u ON u.id = i.user_id WHERE u.phone = '+919800000098'`, { type: QueryTypes.SELECT });
    expect(JSON.stringify(raw)).not.toContain('123456789012');
  });
});

describe('staff actions', () => {
  it('cancels a paid booking with the policy refund, logs it, and tells the rider why a document was rejected', async () => {
    const { agent, booking } = await confirmedBooking('+919800000100', 'hunter-350', window(200));
    const staff = await staffAgent('+919800000101');
    const res = await staff.post(`/api/v1/admin/bookings/${booking.id}/cancel`).set('Idempotency-Key', newKey()).send({ reason: 'Bike damaged in a fall' }).expect(200);
    expect(res.body.data).toMatchObject({ booking: { status: 'CANCELLED' }, refund: { pct: 100, refundPaise: booking.totalPaise } });
    const detail = await staff.get(`/api/v1/admin/bookings/${booking.id}`).expect(200);
    const activity = detail.body.data.activity.map((a: any) => `${a.text} | ${a.by}`);
    expect(activity).toEqual(expect.arrayContaining([expect.stringMatching(/^Booking cancelled: staff: Bike damaged in a fall \| /), expect.stringMatching(/^Payment captured · ₹\d+\.\d\d \| System$/), expect.stringMatching(/^Refund sent/)]));

    const p = await agent.post('/api/v1/kyc/documents/presign').send({ type: 'DL', contentType: 'image/jpeg' }).expect(200);
    const doc = await agent.post('/api/v1/kyc/documents').send({ type: 'DL', number: 'UK0720190012345', fileKey: p.body.data.fileKey }).expect(201);
    await staff.patch(`/api/v1/admin/kyc/${doc.body.data.id}`).send({ status: 'REJECTED', note: 'Photo blurry' }).expect(200);
    const mine = await agent.get('/api/v1/kyc/documents').expect(200);
    expect(mine.body.data[0]).toMatchObject({ status: 'REJECTED', note: 'Photo blurry' });
  });
});

const binary = (res: any, cb: (err: Error | null, body: Buffer) => void) => {
  const chunks: Buffer[] = []; res.on('data', (c: Buffer) => chunks.push(c)); res.on('end', () => cb(null, Buffer.concat(chunks)));
};

describe('documents as PDF', () => {
  it('issues the rental slip from payment on, freezes it at signing, verifies its seal and serves the invoice as PDF', async () => {
    const { agent, booking } = await confirmedBooking('+919800000110', 'scram-440', window(210, 48));
    const staff = await staffAgent('+919800000111');
    expect((await agent.get(`/api/v1/bookings/${booking.id}`)).body.data.slipNo).toBeGreaterThan(0);

    const paid = await agent.get(`/api/v1/bookings/${booking.id}/slip.pdf`).buffer(true).parse(binary).expect(200);
    expect(paid.headers['content-type']).toBe('application/pdf');
    expect((paid.body as Buffer).subarray(0, 5).toString()).toBe('%PDF-');
    await (await loginAs('+919800000112')).get(`/api/v1/bookings/${booking.id}/slip.pdf`).expect(404);

    // The QR code's link: genuine for this slip, not for a changed seal.
    const { slipService } = await import('../../src/modules/slip/slip.service');
    const url = new URL((await slipService.build(booking.id)).staffSeal.verifyUrl);
    const q = { st: url.searchParams.get('st')!, s: url.searchParams.get('s')! };
    const ok = (await request(app).get(`/api/v1/slips/${booking.code}/verify`).query(q).expect(200)).body.data;
    expect(ok).toMatchObject({ genuine: true, current: true, code: booking.code, stage: 'PAID' });
    expect(JSON.stringify(ok)).not.toContain('+91');
    const forged = q.s.slice(0, -2) + (q.s.endsWith('AA') ? 'BA' : 'AA');
    expect((await request(app).get(`/api/v1/slips/${booking.code}/verify`).query({ ...q, s: forged }).expect(200)).body.data.genuine).toBe(false);
    expect((await request(app).get(`/api/v1/slips/${booking.code}/verify`).query({ ...q, st: 'SIGNED' }).expect(200)).body.data.genuine).toBe(false);

    await readyToSign(agent, staff, booking.id, 500);
    await agent.get(`/api/v1/bookings/${booking.id}/agreement`).expect(404);
    await agent.post(`/api/v1/bookings/${booking.id}/start`).send(sign).expect(200);
    const link = await agent.get(`/api/v1/bookings/${booking.id}/agreement`).expect(200); // app 1.1.0
    const u = new URL(link.body.data.url);
    expect(u.searchParams.get('key')).toBe(`slips/${booking.id}/signed.pdf`);
    const file = await request(app).get(u.pathname + u.search).buffer(true).parse(binary).expect(200);
    expect((file.body as Buffer).subarray(0, 5).toString()).toBe('%PDF-');
    // The paid-stage QR still checks out after signing, and says a newer slip exists.
    expect((await request(app).get(`/api/v1/slips/${booking.code}/verify`).query(q).expect(200)).body.data).toMatchObject({ genuine: true, current: false, stage: 'SIGNED' });

    const inv = await agent.get(`/api/v1/bookings/${booking.id}/invoice.pdf`).buffer(true).parse(binary).expect(200);
    expect(inv.headers['content-type']).toBe('application/pdf');
    const { invoicePdf } = await import('../../src/jobs/processors/invoicePdf');
    await expect(invoicePdf({ data: { bookingId: booking.id } } as any)).resolves.toMatchObject({ invoice: expect.stringMatching(/^VR-INV-/) });
  });

  it('stores the accepted terms version and rejects an old one', async () => {
    const agent = await loginAs('+919800000113');
    const { booking, razorpayOrderId } = (await agent.post('/api/v1/bookings').set('Idempotency-Key', newKey()).send(bookingBody('activa-125', window(212, 24))).expect(201)).body.data;
    expect((await agent.post(`/api/v1/bookings/${booking.id}/terms`).send({ termsVersion: '2020-01-01' }).expect(422)).body.error.code).toBe('VALIDATION');
    const { TERMS_VERSION } = await import('@valleyride/shared');
    const accepted = (await agent.post(`/api/v1/bookings/${booking.id}/terms`).send({ termsVersion: TERMS_VERSION }).expect(200)).body.data;
    expect(accepted).toMatchObject({ termsVersion: TERMS_VERSION, termsAcceptedAt: expect.any(String) });
    await capture(razorpayOrderId, booking.totalPaise);
    expect((await agent.post(`/api/v1/bookings/${booking.id}/terms`).send({ termsVersion: TERMS_VERSION }).expect(409)).body.error.code).toBe('INVALID_TRANSITION');
  });
});

describe('idempotency', () => {
  it('replays the first response for a repeated key instead of refunding twice', async () => {
    const { agent, booking } = await confirmedBooking('+919800000120', 'activa-125', window(220));
    const key = newKey();
    const first = await agent.post(`/api/v1/bookings/${booking.id}/cancel`).set('Idempotency-Key', key).send({}).expect(200);
    const again = await agent.post(`/api/v1/bookings/${booking.id}/cancel`).set('Idempotency-Key', key).send({}).expect(200);
    expect(again.headers['idempotent-replayed']).toBe('true');
    expect(again.body.data).toEqual(first.body.data);
    const refunds = await sequelize.query<any>(`SELECT COUNT(*)::int AS n FROM payments WHERE booking_id = :id AND kind = 'REFUND'`, { replacements: { id: booking.id }, type: QueryTypes.SELECT });
    expect(refunds[0].n).toBe(1);
    await agent.post(`/api/v1/bookings/${booking.id}/cancel`).send({}).expect(400);
    const audit = await sequelize.query<any>(`SELECT action FROM audit_logs WHERE entity_id = :id ORDER BY id`, { replacements: { id: booking.id }, type: QueryTypes.SELECT });
    expect(audit.map((a: any) => a.action)).toEqual(['payment.captured', 'booking.cancelled', 'payment.refund']);
  });
});

describe('pricing rules', () => {
  it('applies a seasonal multiplier and custom tiers from pricing_rules to quotes and holds', async () => {
    const admin = await adminAgent('+919800000121');
    const w = window(230, 72);
    const day = new Date(new Date(w.startAt).getTime() + 5.5 * 3_600_000).toISOString().slice(0, 10);
    const season = await admin.post('/api/v1/admin/pricing-rules').send({ vehicleModelId: fixture.model['hunter-350'], seasonFrom: day, seasonTo: day, multiplier: 1.5 }).expect(201);
    await admin.post('/api/v1/admin/pricing-rules').send({ minDays: 3, discountPct: 10, seasonFrom: day, seasonTo: day }).expect(422);

    const avail = await request(app).get('/api/v1/availability').query({ ...w, pickup: fixture.locations[0] }).expect(200);
    const hunter = avail.body.data.find((r: any) => r.model_id === fixture.model['hunter-350']);
    const expected = quote({ pricePerDayPaise: Math.round(119_900 * 1.5), depositPaise: 500_000, kmPerDay: 200 }, new Date(w.startAt), new Date(w.endAt));
    expect(hunter.quote.payNowPaise).toBe(expected.payNowPaise);

    const agent = await loginAs('+919800000122');
    const held = await agent.post('/api/v1/bookings').set('Idempotency-Key', newKey()).send(bookingBody('hunter-350', w)).expect(201);
    expect(held.body.data.booking).toMatchObject({ totalPaise: expected.payNowPaise, tierPct: 10 });
    await admin.delete(`/api/v1/admin/pricing-rules/${season.body.data.id}`).expect(204);
    const after = await request(app).post('/api/v1/quotes').send(bookingBody('hunter-350', w)).expect(200);
    expect(after.body.data.rentalInclGstPaise).toBe(3 * 119_900);
  });

  it('rejects a pickup in the past', async () => {
    const res = await request(app).get('/api/v1/availability').query({ startAt: new Date(Date.now() - 2 * 3_600_000).toISOString(), endAt: new Date(Date.now() + 86_400_000).toISOString() }).expect(422);
    expect(JSON.stringify(res.body)).toContain('past');
  });
});

describe('route guide CMS', () => {
  it('lets staff edit a guide and the public page sees it', async () => {
    const staff = await staffAgent('+919800000123');
    const list = await staff.get('/api/v1/admin/routes').expect(200);
    expect(list.body.data.map((r: any) => r.slug)).toEqual(['dehradun-mussoorie', 'dehradun-rishikesh', 'sahastradhara-loop', 'maldevta']);
    const g = list.body.data[0];
    await staff.patch(`/api/v1/admin/routes/${g.id}`).send({ ...g, bodyMd: 'About 1.5 hours.\n\n- Pick up at Dehradun · ISBT — Fill up before the climb.' }).expect(200);
    const pub = await request(app).get(`/api/v1/routes/${g.slug}`).expect(200);
    expect(pub.body.data.bodyMd).toContain('Fill up before the climb');
  });
});

describe('model pages and route pages', () => {
  it('serves 2026 specs for every model and stops, tips and credited photos for every route', async () => {
    const models = await request(app).get('/api/v1/vehicle-models').expect(200);
    for (const m of models.body.data) {
      expect(m.specs.modelYear).toBe(2026);
      expect(m.specs.mileage.tankL).toBeGreaterThan(0);
      expect(m.specs.terrain.length).toBeGreaterThanOrEqual(4);
    }
    const routes = await request(app).get('/api/v1/routes').expect(200);
    for (const r of routes.body.data) {
      expect(r.stops.filter((s: any) => s.section === 'way').length).toBeGreaterThanOrEqual(3);
      expect(r.tips.length).toBeGreaterThan(0);
      expect(r.cover.credit).toBeTruthy();
      for (const p of [r.cover, ...r.stops.map((s: any) => s.photo).filter(Boolean)]) {
        expect(p.source).toMatch(/^https:\/\/commons\.wikimedia\.org\//);
        const img = await request(app).get(p.url).expect(200);
        expect(img.headers['content-type']).toBe('image/jpeg');
        expect(img.headers['cross-origin-resource-policy']).toBe('cross-origin');
      }
    }
    const mussoorie = routes.body.data.find((r: any) => r.slug === 'dehradun-mussoorie');
    expect(mussoorie.stops.map((s: any) => s.name)).toContain('Maggi points');
  });

  it('lets staff replace a model page and rejects malformed specs', async () => {
    const staff = await staffAgent('+919800000125');
    const m = (await request(app).get('/api/v1/vehicle-models/hunter-350').expect(200)).body.data;
    const specs = { ...m.specs, fromUs: ['Two ISI helmets come with every booking.'] };
    const saved = await staff.put(`/api/v1/admin/vehicle-models/${m.id}/specs`).send(specs).expect(200);
    expect(saved.body.data.specs.fromUs).toEqual(['Two ISI helmets come with every booking.']);
    const pub = await request(app).get('/api/v1/vehicle-models/hunter-350').expect(200);
    expect(pub.body.data.specs.fromUs).toHaveLength(1);
    await staff.put(`/api/v1/admin/vehicle-models/${m.id}/specs`).send({ ...specs, terrain: [{ label: 'City', score: 9, note: 'x' }] }).expect(422);
    const rider = await loginAs('+919800000126');
    await rider.put(`/api/v1/admin/vehicle-models/${m.id}/specs`).send(specs).expect(403);
    const audit = await sequelize.query<any>(`SELECT COUNT(*)::int AS n FROM audit_logs WHERE action = 'content.specs' AND entity_id = :id`, { replacements: { id: m.id }, type: QueryTypes.SELECT });
    expect(audit[0].n).toBe(1);
  });

  it('saves route stops from the CMS and validates them', async () => {
    const staff = await staffAgent('+919800000127');
    const g = (await staff.get('/api/v1/admin/routes').expect(200)).body.data.find((r: any) => r.slug === 'sahastradhara-loop');
    const stops = [...g.stops, { name: 'Test chai stall', kind: 'food', section: 'eat', km: null, blurb: 'Ginger chai by the stream.' }];
    await staff.patch(`/api/v1/admin/routes/${g.id}`).send({ ...g, stops }).expect(200);
    const pub = await request(app).get('/api/v1/routes/sahastradhara-loop').expect(200);
    expect(pub.body.data.stops.at(-1).name).toBe('Test chai stall');
    await staff.patch(`/api/v1/admin/routes/${g.id}`).send({ ...g, stops: [{ name: 'Bad', kind: 'spaceport', section: 'way', blurb: 'x' }] }).expect(422);
    await staff.patch(`/api/v1/admin/routes/${g.id}`).send({ ...g, cover: { url: 'http://insecure.example/x.jpg', credit: 'x' } }).expect(422);
  });
});

describe('notifications and scheduled jobs', () => {
  it('stores Expo push tokens per device', async () => {
    const agent = await loginAs('+919800000130');
    await agent.post('/api/v1/me/push-tokens').send({ token: 'ExponentPushToken[abc123]', platform: 'ios' }).expect(204);
    await agent.post('/api/v1/me/push-tokens').send({ token: 'ExponentPushToken[abc123]', platform: 'ios' }).expect(204);
    await agent.post('/api/v1/me/push-tokens').send({ token: 'not-a-token', platform: 'ios' }).expect(422);
    const rows = await sequelize.query<any>(`SELECT COUNT(*)::int AS n FROM push_tokens WHERE token = 'ExponentPushToken[abc123]'`, { type: QueryTypes.SELECT });
    expect(rows[0].n).toBe(1);
    await agent.delete('/api/v1/me/push-tokens').send({ token: 'ExponentPushToken[abc123]' }).expect(204);
  });

  it('reminds riders due back within 24 h, alerts on expiring documents and marks late repayments', async () => {
    const { returnReminder } = await import('../../src/jobs/processors/returnReminder');
    const { docExpiry } = await import('../../src/jobs/processors/docExpiry');
    const { repaymentDue } = await import('../../src/jobs/processors/repaymentDue');
    const { booking } = await confirmedBooking('+919800000131', 'hunter-350', window(240));
    await sequelize.query(`UPDATE bookings SET status = 'ONGOING', start_at = now() - interval '1 day', end_at = now() + interval '20 hours' WHERE id = :id`, { replacements: { id: booking.id } });
    expect((await returnReminder({} as any)).reminded).toBeGreaterThanOrEqual(1);

    await sequelize.query(`INSERT INTO vehicle_documents (vehicle_id, type, number, expires_on)
      SELECT id, 'INSURANCE', 'POL-7731', (now() AT TIME ZONE 'Asia/Kolkata')::date + 7 FROM vehicles WHERE status = 'ACTIVE' LIMIT 1`);
    expect((await docExpiry({} as any)).alerts).toBeGreaterThanOrEqual(1);

    await sequelize.query(`UPDATE repayment_schedules SET due_date = (now() AT TIME ZONE 'Asia/Kolkata')::date - 2 WHERE id = (SELECT id FROM repayment_schedules WHERE status = 'DUE' ORDER BY due_date LIMIT 1)`);
    expect((await repaymentDue({} as any)).late).toBeGreaterThanOrEqual(1);
  });

  it('keeps Valley Ride Capital read-only until it is switched on', async () => {
    const { env } = await import('../../src/config/env');
    const admin = await adminAgent('+919800000132');
    env.CAPITAL_PORTAL_ENABLED = false;
    try {
      const res = await admin.post('/api/v1/admin/investors').send({ phone: '+919800000133', fullName: 'Not Yet' }).expect(403);
      expect(res.body.error.code).toBe('CAPITAL_CLOSED');
      await request(app).post('/api/v1/investor/calculate').send({ principalPaise: 100_000_00, annualRatePct: 18, months: 12, structure: 'amortizing', startDate: '2026-11-01' }).expect(200);
    } finally { env.CAPITAL_PORTAL_ENABLED = true; }
  });
});

describe('OpenAPI', () => {
  it('serves a spec that documents every /api/v1 route', async () => {
    const res = await request(app).get('/api/docs/openapi.json').expect(200);
    expect(res.body.openapi).toBe('3.1.0');
    const { apiRouter } = await import('../../src/routes');
    const { OPERATIONS } = await import('../../src/docs/openapi');
    const documented = new Set(OPERATIONS.map(([m, p]) => `${m} ${p}`));
    const live: string[] = [];
    const walk = (stack: any[]) => stack.forEach((l) => {
      if (l.route) Object.keys(l.route.methods).forEach((m) => live.push(`${m} ${l.route.path}`));
      else if (l.handle?.stack) walk(l.handle.stack);
    });
    walk((apiRouter as any).stack);
    const missing = live.filter((r) => !documented.has(r) && !r.includes('/dev/'));
    expect(missing).toEqual([]);
    await request(app).get('/api/docs').expect(200).expect('Content-Type', /html/);
  });
});

describe('Checkout callback', () => {
  it('keeps the provider order available after a failed attempt so a reloaded checkout can retry', async () => {
    const agent = await loginAs('+919800000142');
    const created = await agent.post('/api/v1/bookings').set('Idempotency-Key', newKey()).send(bookingBody('hunter-350', window(252))).expect(201);
    const { booking, razorpayOrderId } = created.body.data;
    const event = { event: 'payment.failed', payload: { payment: { entity: { id: 'pay_declined', order_id: razorpayOrderId, amount: booking.totalPaise, status: 'failed' } } } };
    const { raw, signature } = signWebhook(event);
    await request(app).post('/api/v1/webhooks/razorpay').set('Content-Type', 'application/json')
      .set('X-Razorpay-Signature', signature).set('X-Razorpay-Event-Id', newKey()).send(raw).expect(200);
    const detail = await agent.get(`/api/v1/bookings/${booking.id}`).expect(200);
    expect(detail.body.data.pendingOrderId).toBe(razorpayOrderId);
    await capture(razorpayOrderId, booking.totalPaise);
    expect((await agent.get(`/api/v1/bookings/${booking.id}`)).body.data.status).toBe('CONFIRMED');
  });

  it('does not confirm a captured payment with the wrong amount or currency', async () => {
    const agent = await loginAs('+919800000141');
    const created = await agent.post('/api/v1/bookings').set('Idempotency-Key', newKey()).send(bookingBody('hunter-350', window(254))).expect(201);
    const { booking, razorpayOrderId } = created.body.data;
    for (const details of [{ amount: booking.totalPaise - 1, currency: 'INR' }, { amount: booking.totalPaise, currency: 'USD' }]) {
      const event = { event: 'payment.captured', payload: { payment: { entity: { id: 'pay_mismatch', order_id: razorpayOrderId, status: 'captured', ...details } } } };
      const { raw, signature } = signWebhook(event);
      const res = await request(app).post('/api/v1/webhooks/razorpay').set('Content-Type', 'application/json')
        .set('X-Razorpay-Signature', signature).set('X-Razorpay-Event-Id', newKey()).send(raw).expect(400);
      expect(res.body.error.code).toBe('PAYMENT_AMOUNT_MISMATCH');
    }
    const detail = await agent.get(`/api/v1/bookings/${booking.id}`).expect(200);
    expect(detail.body.data.status).toBe('PENDING_PAYMENT');
    await capture(razorpayOrderId, booking.totalPaise);
    expect((await agent.get(`/api/v1/bookings/${booking.id}`)).body.data.status).toBe('CONFIRMED');
  });

  it('confirms from the signed Checkout result without waiting for the webhook, and rejects a forged signature', async () => {
    const { createHmac } = await import('node:crypto');
    const agent = await loginAs('+919800000140');
    const created = await agent.post('/api/v1/bookings').set('Idempotency-Key', newKey()).send(bookingBody('hunter-350', window(250))).expect(201);
    const orderId = created.body.data.razorpayOrderId;
    const paymentId = `pay_for_${orderId}`;
    const signature = createHmac('sha256', 'dummy').update(`${orderId}|${paymentId}`).digest('hex');
    await agent.post('/api/v1/payments/verify').send({ orderId, paymentId, signature: 'a'.repeat(64) }).expect(400);
    const ok = await agent.post('/api/v1/payments/verify').send({ orderId, paymentId, signature }).expect(200);
    expect(ok.body.data).toMatchObject({ status: 'CONFIRMED', paymentRefunded: false });
    await agent.post('/api/v1/payments/verify').send({ orderId, paymentId, signature }).expect(200); // repeat is harmless
  });
});

describe('money that has nowhere to go', () => {
  it('refunds a payment that arrives after the hold has expired instead of keeping it', async () => {
    const agent = await loginAs('+919800000150');
    const created = await agent.post('/api/v1/bookings').set('Idempotency-Key', newKey()).send(bookingBody('hunter-350', window(260))).expect(201);
    const { booking, razorpayOrderId } = created.body.data;
    await sequelize.query(`UPDATE bookings SET hold_expires_at = now() - interval '1 minute' WHERE id = :id`, { replacements: { id: booking.id } });
    await holdExpiry({ data: { bookingId: booking.id } } as any);

    await capture(razorpayOrderId, booking.totalPaise);

    expect((await agent.get(`/api/v1/bookings/${booking.id}`)).body.data.status).toBe('EXPIRED');
    const refunds = await sequelize.query<any>(`SELECT amount_paise, status, raw->>'reason' AS reason FROM payments WHERE booking_id = :id AND kind = 'REFUND'`,
      { replacements: { id: booking.id }, type: QueryTypes.SELECT });
    expect(refunds).toEqual([{ amount_paise: booking.totalPaise, status: 'REFUNDED', reason: 'paid after the hold ended' }]);
  });

  it('tells the checkout callback when a late payment was refunded', async () => {
    const { createHmac } = await import('node:crypto');
    const agent = await loginAs('+919800000152');
    const created = await agent.post('/api/v1/bookings').set('Idempotency-Key', newKey()).send(bookingBody('hunter-350', window(264))).expect(201);
    const { booking, razorpayOrderId: orderId } = created.body.data;
    await sequelize.query(`UPDATE bookings SET hold_expires_at = now() - interval '1 minute' WHERE id = :id`, { replacements: { id: booking.id } });
    await holdExpiry({ data: { bookingId: booking.id } } as any);

    const paymentId = `pay_for_${orderId}`;
    const signature = createHmac('sha256', 'dummy').update(`${orderId}|${paymentId}`).digest('hex');
    const res = await agent.post('/api/v1/payments/verify').send({ orderId, paymentId, signature }).expect(200);
    expect(res.body.data).toMatchObject({ status: 'EXPIRED', paymentRefunded: true });
  });

  it('marks a refund FAILED on refund.failed so the deposit is not settled, and logs it', async () => {
    const { booking } = await confirmedBooking('+919800000151', 'hunter-350', window(262));
    const refundId = `rfnd_fail_${Date.now()}`;
    await sequelize.query(`INSERT INTO payments (booking_id, kind, amount_paise, status, provider_payment_id) VALUES (:id, 'REFUND', 1000, 'CREATED', :refundId)`,
      { replacements: { id: booking.id, refundId } });
    const { raw, signature } = signWebhook({ event: 'refund.failed', payload: { refund: { entity: { id: refundId, amount: 1000 } } } });
    await request(app).post('/api/v1/webhooks/razorpay').set('Content-Type', 'application/json')
      .set('X-Razorpay-Signature', signature).set('X-Razorpay-Event-Id', `evt_${newKey()}`).send(raw).expect(200);

    const [row] = await sequelize.query<any>(`SELECT status FROM payments WHERE provider_payment_id = :refundId`, { replacements: { refundId }, type: QueryTypes.SELECT });
    expect(row.status).toBe('FAILED');
    const audits = await sequelize.query<any>(`SELECT action FROM audit_logs WHERE entity_id = :id AND action = 'payment.refund_failed'`,
      { replacements: { id: booking.id }, type: QueryTypes.SELECT });
    expect(audits).toHaveLength(1);
  });
});

describe('password guessing and staff resets', () => {
  it('caps wrong passwords per phone even when every guess comes from a new IP', async () => {
    const phone = '+919800000160';
    await loginAs(phone);
    for (let i = 1; i <= 10; i++) {
      await request(app).post('/api/v1/auth/login').set('X-Forwarded-For', `10.0.0.${i}`).send({ phone, password: `guess-${i}` }).expect(401);
    }
    const res = await request(app).post('/api/v1/auth/login').set('X-Forwarded-For', '10.0.0.99').send({ phone, password: TEST_PASSWORD }).expect(429);
    expect(res.body.error.code).toBe('RATE_LIMITED');
  });

  it('staff give a rider a temporary password, but cannot reset staff; every old session ends', async () => {
    const rider = await loginAs('+919800000161');
    const staff = await staffAgent('+919800000162');
    await loginAs('+919800000163');
    await sequelize.query(`UPDATE users SET role = 'admin' WHERE phone = '+919800000163'`);

    await rider.get('/api/v1/me').expect(200);
    await rider.post('/api/v1/admin/users/password-reset').send({ phone: '+919800000161' }).expect(403);
    const res = await staff.post('/api/v1/admin/users/password-reset').send({ phone: '+919800000161' }).expect(200);
    const temp = res.body.data.temporaryPassword as string;
    expect(temp).toMatch(/^[A-Za-z2-9]{10}$/);
    await rider.post('/api/v1/auth/refresh').expect(401);
    await request(app).post('/api/v1/auth/login').send({ phone: '+919800000161', password: temp }).expect(200);

    await staff.post('/api/v1/admin/users/password-reset').send({ phone: '+919800000163' }).expect(403);
    await staff.post('/api/v1/admin/users/password-reset').send({ phone: '+919800000169' }).expect(404);
    const [log] = await sequelize.query<any>(`SELECT action, actor_id FROM audit_logs WHERE action = 'user.password_reset' ORDER BY created_at DESC LIMIT 1`, { type: QueryTypes.SELECT });
    expect(log.action).toBe('user.password_reset');
  });

  it('answers 413, not 500, for a body over the size limit', async () => {
    const res = await request(app).post('/api/v1/quotes').set('Content-Type', 'application/json').send(JSON.stringify({ pad: 'x'.repeat(1_100_000) })).expect(413);
    expect(res.body.error.code).toBe('BAD_REQUEST');
  });
});

describe('complete booking contract regressions', () => {
  it('charges the listed one-day ₹649 including GST, plus only the ₹2,000 deposit', async () => {
    const agent = await loginAs('+919800000201');
    const input = bookingBody('activa-125', window(400, 24));
    const q = (await request(app).post('/api/v1/quotes').send(input).expect(200)).body.data;
    expect(q).toMatchObject({ totalPaise: 64_900, payNowPaise: 264_900, pricesIncludeGst: true });
    expect(q.rentalPaise - q.discountPaise + q.feesPaise + q.taxPaise).toBe(64_900);
    const changed = await agent.post('/api/v1/bookings').set('Idempotency-Key', newKey()).send({ ...input, expectedPayNowPaise: 276_582 }).expect(409);
    expect(changed.body.error.code).toBe('QUOTE_CHANGED');
    const held = await agent.post('/api/v1/bookings').set('Idempotency-Key', newKey()).send({ ...input, expectedPayNowPaise: q.payNowPaise }).expect(201);
    expect(held.body.data.booking.totalPaise).toBe(264_900);
  });

  it('allows an admin to book their own ride while preserving booking ownership', async () => {
    const admin = await adminAgent('+919800000202');
    const held = await admin.post('/api/v1/bookings').set('Idempotency-Key', newKey()).send(bookingBody('activa-125', window(404, 24))).expect(201);
    const stranger = await loginAs('+919800000203');
    await stranger.get(`/api/v1/bookings/${held.body.data.booking.id}`).expect(404);
    await stranger.post(`/api/v1/bookings/${held.body.data.booking.id}/cancel`).set('Idempotency-Key', newKey()).send({}).expect(404);
  });

  it('keeps a booking attempt durable after losing its Redis response and rejects changed dates', async () => {
    const { getRedis } = await import('../../src/jobs/queue');
    const agent = await loginAs('+919800000204');
    const key = newKey(), input = bookingBody('activa-125', window(408, 24));
    const first = await agent.post('/api/v1/bookings').set('Idempotency-Key', key).send(input).expect(201);
    const keys = await getRedis().keys(`idem:*:${key}`); if (keys.length) await getRedis().del(...keys);
    const again = await agent.post('/api/v1/bookings').set('Idempotency-Key', key).send(input).expect(201);
    expect(again.body.data.booking.id).toBe(first.body.data.booking.id);
    expect(again.body.data.razorpayOrderId).toBe(first.body.data.razorpayOrderId);
    const mismatch = await agent.post('/api/v1/bookings').set('Idempotency-Key', key).send({ ...input, ...window(409, 24) }).expect(409);
    expect(mismatch.body.error.code).toBe('IDEMPOTENCY_MISMATCH');
    const [counts] = await sequelize.query<any>('SELECT COUNT(*)::int AS n FROM payments WHERE booking_id = :id', { replacements: { id: first.body.data.booking.id }, type: QueryTypes.SELECT });
    expect(counts.n).toBe(1);
  });

  it('rejects inactive hubs and pickup or return outside published desk hours', async () => {
    const input = bookingBody('activa-125', window(412, 24));
    const closed = { ...input, startAt: new Date(Date.parse(input.startAt) + 13 * 3_600_000).toISOString(), endAt: new Date(Date.parse(input.endAt) + 13 * 3_600_000).toISOString() };
    expect((await request(app).post('/api/v1/quotes').send(closed).expect(422)).body.error.code).toBe('DESK_CLOSED');
    await sequelize.query('UPDATE locations SET is_active = false WHERE id = :id', { replacements: { id: fixture.locations[0] } });
    try { expect((await request(app).get('/api/v1/availability').query({ ...window(412), pickup: fixture.locations[0] }).expect(422)).body.error.code).toBe('LOCATION_UNAVAILABLE'); }
    finally { await sequelize.query('UPDATE locations SET is_active = true WHERE id = :id', { replacements: { id: fixture.locations[0] } }); }
  });

  it('never allocates a bike from a different physical hub', async () => {
    const agent = await loginAs('+919800000205');
    const w = window(416, 24);
    const first = await agent.post('/api/v1/bookings').set('Idempotency-Key', newKey()).send(bookingBody('hunter-350', w, fixture.soloHub)).expect(201);
    expect((await agent.post('/api/v1/bookings').set('Idempotency-Key', newKey()).send(bookingBody('hunter-350', w, fixture.soloHub)).expect(409)).body.error.code).toBe('NO_AVAILABILITY');
    const [v] = await sequelize.query<any>('SELECT COALESCE(v.current_location_id, v.home_location_id) AS hub FROM vehicles v JOIN bookings b ON b.vehicle_id = v.id WHERE b.id = :id', { replacements: { id: first.body.data.booking.id }, type: QueryTypes.SELECT });
    expect(v.hub).toBe(fixture.soloHub);
  });

  it('rejects a one-way trip that would strand the next reserved pickup', async () => {
    const agent = await loginAs('+919800000206');
    await agent.post('/api/v1/bookings').set('Idempotency-Key', newKey()).send(bookingBody('hunter-350', window(422, 24), fixture.soloHub)).expect(201);
    const earlier = { ...bookingBody('hunter-350', window(420, 24), fixture.soloHub), returnLocationId: fixture.locations[1] };
    expect((await agent.post('/api/v1/bookings').set('Idempotency-Key', newKey()).send(earlier).expect(409)).body.error.code).toBe('NO_AVAILABILITY');
  });

  it('refunds a capture after the hold deadline even before the expiry worker runs', async () => {
    const agent = await loginAs('+919800000207');
    const { booking, razorpayOrderId } = (await agent.post('/api/v1/bookings').set('Idempotency-Key', newKey()).send(bookingBody('activa-125', window(426, 24))).expect(201)).body.data;
    await sequelize.query("UPDATE bookings SET hold_expires_at = now() - interval '1 second' WHERE id = :id", { replacements: { id: booking.id } });
    await capture(razorpayOrderId, booking.totalPaise);
    expect((await agent.get(`/api/v1/bookings/${booking.id}`)).body.data.status).not.toBe('CONFIRMED');
    const refunds = await sequelize.query<any>("SELECT amount_paise, status FROM payments WHERE booking_id = :id AND kind = 'REFUND'", { replacements: { id: booking.id }, type: QueryTypes.SELECT });
    expect(refunds).toEqual([{ amount_paise: 264_900, status: 'REFUNDED' }]);
  });

  it('refunds the superseded coupon order and confirms only the reviewed replacement amount', async () => {
    const admin = await adminAgent('+919800000208');
    await admin.post('/api/v1/admin/coupons').send({ code: 'FLOW10', percentOff: 10 }).expect(201);
    const agent = await loginAs('+919800000209');
    const { booking, razorpayOrderId } = (await agent.post('/api/v1/bookings').set('Idempotency-Key', newKey()).send(bookingBody('activa-125', window(430, 24))).expect(201)).body.data;
    const revised = (await agent.post(`/api/v1/bookings/${booking.id}/coupon`).set('Idempotency-Key', newKey()).send({ code: 'FLOW10' }).expect(200)).body.data;
    expect(revised.booking.totalPaise).toBe(258_410);
    await capture(razorpayOrderId, booking.totalPaise);
    expect((await agent.get(`/api/v1/bookings/${booking.id}`)).body.data.status).toBe('PENDING_PAYMENT');
    await capture(revised.razorpayOrderId, revised.booking.totalPaise);
    expect((await agent.get(`/api/v1/bookings/${booking.id}`)).body.data.status).toBe('CONFIRMED');
  });

  it('replays an applied extension after losing Redis without creating another payment', async () => {
    const { getRedis } = await import('../../src/jobs/queue');
    const { agent, booking } = await confirmedBooking('+919800000210', 'activa-125', window(434, 24));
    const key = newKey(), endAt = new Date(Date.parse(booking.endAt) + 86_400_000).toISOString();
    const first = (await agent.post(`/api/v1/bookings/${booking.id}/extend`).set('Idempotency-Key', key).send({ endAt }).expect(201)).body.data;
    await capture(first.razorpayOrderId, first.payPaise);
    const keys = await getRedis().keys(`idem:*:${key}`); if (keys.length) await getRedis().del(...keys);
    const again = (await agent.post(`/api/v1/bookings/${booking.id}/extend`).set('Idempotency-Key', key).send({ endAt }).expect(201)).body.data;
    expect(again.booking.endAt).toBe(endAt); expect(again.razorpayOrderId).toBeNull();
    const [count] = await sequelize.query<any>("SELECT COUNT(*)::int AS n FROM payments WHERE booking_id = :id AND kind = 'EXTRA'", { replacements: { id: booking.id }, type: QueryTypes.SELECT });
    expect(count.n).toBe(1);
  });
});

describe('physical fleet operations', () => {
  it('records current hub separately and audits a relocation, restricted to admins', async () => {
    const admin = await adminAgent('+919800000211');
    const customer = await loginAs('+919800000212');
    const created = (await admin.post('/api/v1/admin/vehicles').send({ vehicleModelId: fixture.model['activa-125'], registrationNo: 'UK07ZZ9911', homeLocationId: fixture.locations[0], odometerKm: 10 }).expect(201)).body.data;
    await customer.patch(`/api/v1/admin/vehicles/${created.id}/location`).send({ locationId: fixture.locations[1], reason: 'Physical transfer' }).expect(403);
    const moved = (await admin.patch(`/api/v1/admin/vehicles/${created.id}/location`).send({ locationId: fixture.locations[1], reason: 'Transferred to station desk' }).expect(200)).body.data;
    expect(moved.home.id).toBe(fixture.locations[0]); expect(moved.current.id).toBe(fixture.locations[1]);
    const [audit] = await sequelize.query<any>("SELECT action FROM audit_logs WHERE entity_id = :id AND action = 'vehicle.relocated'", { replacements: { id: created.id }, type: QueryTypes.SELECT });
    expect(audit.action).toBe('vehicle.relocated');
  });

  it('blocks relocation of a reserved unit and does not free an overdue ongoing bike', async () => {
    const { agent, booking } = await confirmedBooking('+919800000213', 'hunter-350', window(440, 24), fixture.soloHub);
    const admin = await adminAgent('+919800000214');
    const [row] = await sequelize.query<any>('SELECT vehicle_id FROM bookings WHERE id = :id', { replacements: { id: booking.id }, type: QueryTypes.SELECT });
    expect((await admin.patch(`/api/v1/admin/vehicles/${row.vehicle_id}/location`).send({ locationId: fixture.locations[1], reason: 'Would break pickup' }).expect(409)).body.error.code).toBe('VEHICLE_RESERVED');
    await sequelize.query("UPDATE bookings SET status = 'ONGOING', start_at = now() - interval '2 days', end_at = now() - interval '1 day' WHERE id = :id", { replacements: { id: booking.id } });
    try {
      const availability = (await request(app).get('/api/v1/availability').query({ ...window(444, 24), pickup: fixture.soloHub }).expect(200)).body.data;
      expect(availability.find((r: any) => r.model_id === fixture.model['hunter-350']).free).toBe(0);
      const fleet = (await admin.get('/api/v1/admin/vehicles').expect(200)).body.data;
      expect(fleet.find((v: any) => v.id === row.vehicle_id).onRide.bookingId).toBe(booking.id);
    } finally { await sequelize.query("UPDATE bookings SET status = 'CANCELLED' WHERE id = :id", { replacements: { id: booking.id } }); }
    await agent.get(`/api/v1/bookings/${booking.id}`).expect(200);
  });
});

describe('website booking order (owner, 21 December 2026)', () => {
  it('holds without a payment order, takes the rider details during the hold, then makes the order', async () => {
    const agent = await loginAs('+919800000901');
    const res = await agent.post('/api/v1/bookings').set('Idempotency-Key', newKey()).send({ ...bookingBody('activa-125', window(450, 72)), payLater: true }).expect(201);
    const { booking, razorpayOrderId } = res.body.data;
    expect(razorpayOrderId).toBeNull();
    expect(booking.status).toBe('PENDING_PAYMENT');
    expect(booking.billableDays).toBe(3);

    const early = await agent.post(`/api/v1/bookings/${booking.id}/order`).expect(409);
    expect(early.body.error.code).toBe('CHECKIN_REQUIRED');
    await agent.put(`/api/v1/bookings/${booking.id}/checkin`).send(CHECKIN).expect(200);
    const o1 = (await agent.post(`/api/v1/bookings/${booking.id}/order`).expect(200)).body.data.razorpayOrderId;
    expect(o1).toMatch(/^order_test_/);
    const o2 = (await agent.post(`/api/v1/bookings/${booking.id}/order`).expect(200)).body.data.razorpayOrderId;
    expect(o2).toBe(o1); // reloading checkout reuses the order
    await capture(o1, booking.totalPaise);
    expect((await agent.get(`/api/v1/bookings/${booking.id}`).expect(200)).body.data.status).toBe('CONFIRMED');

    const other = await loginAs('+919800000902');
    await other.post(`/api/v1/bookings/${booking.id}/order`).expect(404);
  });

  it('accepts an Aadhaar photo without the number, but a licence still needs its number', async () => {
    const agent = await loginAs('+919800000903', { documents: false });
    const file = async (type: string) => (await agent.post('/api/v1/kyc/documents/presign').send({ type, contentType: 'image/jpeg' }).expect(200)).body.data.fileKey;
    const aadhaarKey = await file('AADHAAR');
    const a = await agent.post('/api/v1/kyc/documents').send({ type: 'AADHAAR', fileKey: aadhaarKey }).expect(201);
    expect(a.body.data.numberMasked).toBe('');
    const dlKey = await file('DL');
    await agent.post('/api/v1/kyc/documents').send({ type: 'DL', fileKey: dlKey }).expect(422);
    await agent.post('/api/v1/kyc/documents').send({ type: 'DL', number: 'UK07 20190012345', fileKey: dlKey }).expect(201);
    await agent.post('/api/v1/bookings').set('Idempotency-Key', newKey()).send({ ...bookingBody('activa-125', window(452, 24)), payLater: true }).expect(201);
  });

  it('lists only models with an active unit, lets the admin fix the odometer and remove a unit with no bookings', async () => {
    const admin = await adminAgent('+919800000904');
    const m = await admin.post('/api/v1/admin/vehicle-models').send({ name: 'Bajaj Dominar 400', category: 'MOTORCYCLE', engineCc: 373, pricePerDayPaise: 149_900, depositPaise: 500_000, kmPerDay: 200, extraKmPaise: 500 }).expect(201);
    const slug = m.body.data.slug as string;
    const publicSlugs = async () => (await request(app).get('/api/v1/vehicle-models').expect(200)).body.data.map((x: any) => x.slug);
    expect(await publicSlugs()).not.toContain(slug);
    expect((await request(app).get('/api/v1/vehicle-models?all=1').expect(200)).body.data.map((x: any) => x.slug)).toContain(slug);
    await request(app).get(`/api/v1/vehicle-models/${slug}`).expect(404);

    const v = await admin.post('/api/v1/admin/vehicles').send({ vehicleModelId: m.body.data.id, registrationNo: 'UK07 DM 4001', homeLocationId: fixture.locations[0], odometerKm: 50 }).expect(201);
    expect(await publicSlugs()).toContain(slug);
    const odo = await admin.patch(`/api/v1/admin/vehicles/${v.body.data.id}`).send({ odometerKm: 1234 }).expect(200);
    expect(odo.body.data.odometerKm).toBe(1234);

    await admin.delete(`/api/v1/admin/vehicles/${v.body.data.id}`).expect(204);
    expect(await publicSlugs()).not.toContain(slug);
    await admin.get(`/api/v1/admin/vehicles/${v.body.data.id}`).expect(404);

    const staff = await staffAgent('+919800000905');
    const busy = (await admin.get('/api/v1/admin/vehicles').expect(200)).body.data.find((x: any) => x.registrationNo !== 'UK07 DM 4001' && x.model.slug === 'activa-125');
    await staff.delete(`/api/v1/admin/vehicles/${busy.id}`).expect(403);
    const anyBooked = (await sequelize.query<{ vehicle_id: string }>('SELECT vehicle_id FROM bookings LIMIT 1', { type: QueryTypes.SELECT }))[0]!;
    expect((await admin.delete(`/api/v1/admin/vehicles/${anyBooked.vehicle_id}`).expect(409)).body.error.code).toBe('HAS_BOOKINGS');
  });

  it('signs up with a name when the website sends one', async () => {
    const agent = request.agent(app);
    await agent.post('/api/v1/auth/register').send({ phone: '+919800000906', password: TEST_PASSWORD, fullName: '  Asha Negi ' }).expect(201);
    expect((await agent.get('/api/v1/me').expect(200)).body.data.fullName).toBe('Asha Negi');
  });
});

describe('ratings and testimonials (owner, 21 December 2026)', () => {
  it('takes stars after the return, shows only consented reviews picked by an admin, with first name and initial', async () => {
    const { agent, booking } = await confirmedBooking('+919800000910', 'activa-125', window(455, 24));
    await agent.put(`/api/v1/bookings/${booking.id}/review`).send({ rating: 5 }).expect(409); // not returned yet
    await agent.patch('/api/v1/me').send({ fullName: 'Kavya Rawat Bisht' }).expect(200);
    await sequelize.query(`UPDATE bookings SET status = 'COMPLETED' WHERE id = :id`, { replacements: { id: booking.id } });
    await agent.put(`/api/v1/bookings/${booking.id}/review`).send({ comment: 'no stars' }).expect(422);

    const r = await agent.put(`/api/v1/bookings/${booking.id}/review`).send({ rating: 5, tags: ['Quick pickup'], comment: 'Smooth ride to Mussoorie' }).expect(200);
    expect(r.body.data).toMatchObject({ rating: 5, publicOk: false });
    expect((await agent.get('/api/v1/me/reviews').expect(200)).body.data).toEqual([{ bookingId: booking.id, rating: 5 }]);

    const admin = await adminAgent('+919800000911');
    const staff = await staffAgent('+919800000912');
    const listed = (await staff.get('/api/v1/admin/reviews').expect(200)).body.data;
    const mine = listed.reviews.find((x: any) => x.booking.id === booking.id);
    expect(mine).toMatchObject({ rating: 5, publicOk: false, featured: false, rider: { name: 'Kavya Rawat Bisht' } });
    expect(listed.summary.count).toBeGreaterThan(0);
    await staff.patch(`/api/v1/admin/reviews/${mine.id}`).send({ featured: true }).expect(403);
    expect((await admin.patch(`/api/v1/admin/reviews/${mine.id}`).send({ featured: true }).expect(409)).body.error.code).toBe('NO_CONSENT');

    await agent.put(`/api/v1/bookings/${booking.id}/review`).send({ rating: 5, tags: ['Quick pickup'], comment: 'Smooth ride to Mussoorie', publicOk: true }).expect(200);
    await admin.patch(`/api/v1/admin/reviews/${mine.id}`).send({ featured: true }).expect(200);
    const site = (await request(app).get('/api/v1/reviews').expect(200)).body.data;
    expect(site).toContainEqual(expect.objectContaining({ name: 'Kavya B.', rating: 5, comment: 'Smooth ride to Mussoorie', model: expect.stringContaining('Activa') }));
    expect(JSON.stringify(site)).not.toContain('919800000910');

    // Withdrawing consent takes it off the website at once.
    await agent.put(`/api/v1/bookings/${booking.id}/review`).send({ rating: 4, publicOk: false }).expect(200);
    expect((await request(app).get('/api/v1/reviews').expect(200)).body.data.some((t: any) => t.name === 'Kavya B.')).toBe(false);
    await customerCannotSeeAdminReviews(agent);
  });
});

async function customerCannotSeeAdminReviews(agent: Awaited<ReturnType<typeof loginAs>>) {
  await agent.get('/api/v1/admin/reviews').expect(403);
}

describe('unpaid holds', () => {
  it('lets one rider hold at most 3 bikes without paying, so nobody can tie up the fleet', async () => {
    const agent = await loginAs('+919800000920');
    const hold = (d: number) => agent.post('/api/v1/bookings').set('Idempotency-Key', newKey()).send({ ...bookingBody('activa-125', window(d, 24)), payLater: true });
    for (const d of [460, 461, 462]) await hold(d).expect(201);
    expect((await hold(463).expect(409)).body.error.code).toBe('TOO_MANY_HOLDS');
    const mine = (await agent.get('/api/v1/bookings').expect(200)).body.data;
    await agent.post(`/api/v1/bookings/${mine[0].id}/cancel`).set("Idempotency-Key", newKey()).send({}).expect(200);
    await hold(463).expect(201);
  });
});

describe('time to pay on the website', () => {
  it('gives up to 10 more minutes after the details are saved, never past 30 minutes from the hold', async () => {
    const agent = await loginAs('+919800000930');
    const b = (await agent.post('/api/v1/bookings').set('Idempotency-Key', newKey()).send({ ...bookingBody('activa-125', window(470, 24)), payLater: true }).expect(201)).body.data.booking;
    await sequelize.query(`UPDATE bookings SET hold_expires_at = now() + interval '2 minutes' WHERE id = :id`, { replacements: { id: b.id } });
    await agent.put(`/api/v1/bookings/${b.id}/checkin`).send(CHECKIN).expect(200);
    let left = (new Date((await agent.get(`/api/v1/bookings/${b.id}`)).body.data.holdExpiresAt).getTime() - Date.now()) / 60_000;
    expect(left).toBeGreaterThan(9); expect(left).toBeLessThanOrEqual(10);
    await sequelize.query(`UPDATE bookings SET created_at = now() - interval '27 minutes', hold_expires_at = now() + interval '1 minute' WHERE id = :id`, { replacements: { id: b.id } });
    await agent.put(`/api/v1/bookings/${b.id}/checkin`).send(CHECKIN).expect(200);
    left = (new Date((await agent.get(`/api/v1/bookings/${b.id}`)).body.data.holdExpiresAt).getTime() - Date.now()) / 60_000;
    expect(left).toBeGreaterThan(2); expect(left).toBeLessThanOrEqual(3);
  });

  it('stops payment when a limited coupon was used up by someone else during the hold', async () => {
    await sequelize.query(`INSERT INTO coupons (code, percent_off, max_uses) VALUES ('ONEONLY', 10, 1)`);
    const agent = await loginAs('+919800000931');
    const b = (await agent.post('/api/v1/bookings').set('Idempotency-Key', newKey()).send({ ...bookingBody('activa-125', window(472, 24)), couponCode: 'ONEONLY', payLater: true }).expect(201)).body.data.booking;
    expect(b.couponCode).toBe('ONEONLY');
    await agent.put(`/api/v1/bookings/${b.id}/checkin`).send(CHECKIN).expect(200);
    await sequelize.query(`UPDATE coupons SET used = 1 WHERE code = 'ONEONLY'`);
    expect((await agent.post(`/api/v1/bookings/${b.id}/order`).expect(409)).body.error.code).toBe('COUPON_USED_UP');
    await agent.post(`/api/v1/bookings/${b.id}/coupon`).set('Idempotency-Key', newKey()).send({ code: null }).expect(200);
    await agent.post(`/api/v1/bookings/${b.id}/order`).expect(200);
  });
});

describe('paying at the desk (owner, 21 December 2026)', () => {
  const holdFor = async (phone: string, day: number) => {
    const agent = await loginAs(phone);
    const b = (await agent.post('/api/v1/bookings').set('Idempotency-Key', newKey()).send({ ...bookingBody('activa-125', window(day, 24)), payLater: true }).expect(201)).body.data.booking;
    return { agent, b };
  };
  const payments = (id: string) => sequelize.query<any>(`SELECT id, kind, status, amount_paise::int AS paise, raw FROM payments WHERE booking_id = :id ORDER BY created_at`, { replacements: { id }, type: QueryTypes.SELECT });

  it('staff take cash for a live hold once, even on a double click, and it becomes an ordinary confirmed booking', async () => {
    const { agent, b } = await holdFor('+919800000940', 480);
    const staff = await staffAgent('+919800000941');
    const pay = (who: typeof agent, body: object = { method: 'CASH' }) => who.post(`/api/v1/admin/bookings/${b.id}/desk-payment`).set('Idempotency-Key', newKey()).send(body);

    expect((await staff.get('/api/v1/admin/desk/holds').expect(200)).body.data.map((h: any) => h.code)).toContain(b.code);
    await agent.get('/api/v1/admin/desk/holds').expect(403);
    await pay(agent).expect(403);
    await pay(staff, { method: 'CARD' }).expect(422);

    const both = await Promise.all([pay(staff), pay(staff)]);
    expect(both.filter((r) => r.status === 200).length).toBeGreaterThanOrEqual(1);
    expect(both.every((r) => r.status === 200 || r.body.error.code === 'ALREADY_PAID')).toBe(true);
    expect((await pay(staff).expect(409)).body.error.code).toBe('ALREADY_PAID');

    const mine = (await agent.get(`/api/v1/bookings/${b.id}`).expect(200)).body.data;
    expect(mine).toMatchObject({ status: 'CONFIRMED', pendingOrderId: null });
    const rows = await payments(b.id);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ kind: 'RENTAL', status: 'CAPTURED', paise: b.totalPaise });
    expect((await agent.get(`/api/v1/bookings/${b.id}/handover`).expect(200)).body.data.paidAtDesk).toBe('CASH');
    await agent.get(`/api/v1/bookings/${b.id}/slip.pdf`).expect(200);
    expect((await staff.get('/api/v1/admin/desk/holds').expect(200)).body.data.map((h: any) => h.code)).not.toContain(b.code);
  });

  it('takes no money for a hold that has ended', async () => {
    const { b } = await holdFor('+919800000942', 482);
    const staff = await staffAgent('+919800000943');
    await sequelize.query(`UPDATE bookings SET hold_expires_at = now() - interval '1 minute' WHERE id = :id`, { replacements: { id: b.id } });
    expect((await staff.post(`/api/v1/admin/bookings/${b.id}/desk-payment`).set('Idempotency-Key', newKey()).send({ method: 'UPI' }).expect(409)).body.error.code).toBe('HOLD_ENDED');
    expect(await payments(b.id)).toHaveLength(0);
  });

  it('keeps the refund of a cancelled desk booking open until staff hand it back', async () => {
    const { agent, b } = await holdFor('+919800000944', 484);
    const staff = await staffAgent('+919800000945');
    await staff.post(`/api/v1/admin/bookings/${b.id}/desk-payment`).set('Idempotency-Key', newKey()).send({ method: 'UPI', reference: '4321' }).expect(200);
    await agent.post(`/api/v1/bookings/${b.id}/cancel`).set('Idempotency-Key', newKey()).send({}).expect(200);
    const refund = (await payments(b.id)).find((p) => p.kind === 'REFUND');
    expect(refund).toMatchObject({ status: 'CREATED', paise: b.totalPaise });
    expect((await agent.get('/api/v1/me/payments')).body.data.lines[0]).toMatchObject({ pending: true, note: 'Cancellation refund · collect it at the desk' });

    const url = `/api/v1/admin/bookings/${b.id}/desk-refund/${refund.id}`;
    await agent.post(url).send({ method: 'CASH' }).expect(403);
    await staff.post(url).send({ method: 'CASH' }).expect(200);
    await staff.post(url).send({ method: 'CASH' }).expect(200); // a second click changes nothing
    expect((await payments(b.id)).filter((p) => p.kind === 'REFUND')).toMatchObject([{ status: 'REFUNDED' }]);
    expect((await agent.get(`/api/v1/bookings/${b.id}`)).body.data.status).toBe('CANCELLED');
  });

  it('refunds an online payment that arrives after the desk already took the money', async () => {
    const { agent, b } = await holdFor('+919800000946', 486);
    const staff = await staffAgent('+919800000947');
    await agent.put(`/api/v1/bookings/${b.id}/checkin`).send(CHECKIN).expect(200);
    const order = (await agent.post(`/api/v1/bookings/${b.id}/order`).expect(200)).body.data.razorpayOrderId;
    await staff.post(`/api/v1/admin/bookings/${b.id}/desk-payment`).set('Idempotency-Key', newKey()).send({ method: 'CASH' }).expect(200);
    const { raw, signature } = signWebhook({ event: 'payment.captured', payload: { payment: { entity: { id: `pay_late_${b.code}`, order_id: order, amount: b.totalPaise, status: 'captured', currency: 'INR' } } } });
    await request(app).post('/api/v1/webhooks/razorpay').set('Content-Type', 'application/json').set('X-Razorpay-Signature', signature).set('X-Razorpay-Event-Id', `evt_${newKey()}`).send(raw).expect(200);
    const rows = await payments(b.id);
    expect(rows.filter((p) => p.kind === 'REFUND')).toMatchObject([{ status: 'REFUNDED', paise: b.totalPaise }]);
    expect((await agent.get(`/api/v1/bookings/${b.id}`)).body.data.status).toBe('CONFIRMED');
  });

  it('shows real demand per model: active units, on a ride now, going out in 24 hours', async () => {
    await invalidate('fleet:demand');
    const rows = (await request(app).get('/api/v1/fleet/demand').expect(200)).body.data;
    const activa = rows.find((r: any) => r.vehicleModelId === fixture.model['activa-125']);
    const [db] = await sequelize.query<any>(`SELECT (SELECT COUNT(*)::int FROM vehicles WHERE vehicle_model_id = :m AND status = 'ACTIVE') AS units,
      (SELECT COUNT(*)::int FROM bookings WHERE vehicle_model_id = :m AND status = 'ONGOING') AS on_ride`, { replacements: { m: fixture.model['activa-125'] }, type: QueryTypes.SELECT });
    expect(activa).toMatchObject({ units: db.units, onRideNow: db.on_ride });
    expect(JSON.stringify(rows)).not.toMatch(/phone|userId|code/);
  });
});

describe('documents and contact details (owner, 22 December 2026)', () => {
  it('lets a rider pay before the documents are approved, but no bike is handed over until they are', async () => {
    const agent = await loginAs('+919800000950', { approved: false });
    const staff = await staffAgent('+919800000951');
    const b = (await agent.post('/api/v1/bookings').set('Idempotency-Key', newKey()).send({ ...bookingBody('activa-125', window(490, 24)), payLater: true }).expect(201)).body.data.booking;
    await agent.put(`/api/v1/bookings/${b.id}/checkin`).send(CHECKIN).expect(200);
    expect((await agent.get(`/api/v1/bookings/${b.id}/checkin`)).body.data).toMatchObject({ missing: [], documentsApproved: false });
    await staff.post(`/api/v1/admin/bookings/${b.id}/desk-payment`).set('Idempotency-Key', newKey()).send({ method: 'CASH' }).expect(200);
    expect((await staff.post(`/api/v1/admin/bookings/${b.id}/handover`).send(PICKUP).expect(409)).body.error.code).toBe('DOCUMENTS_NOT_APPROVED');

    // Not approved at the desk: Valley Ride cancels, and everything paid goes back, even inside 24 hours.
    await sequelize.query(`UPDATE bookings SET start_at = now() + interval '2 hours', end_at = now() + interval '26 hours' WHERE id = :id`, { replacements: { id: b.id } });
    const res = await staff.post(`/api/v1/admin/bookings/${b.id}/cancel`).set('Idempotency-Key', newKey()).send({ reason: 'Documents not approved', fullRefund: true }).expect(200);
    expect(res.body.data.refund).toMatchObject({ pct: 100, refundPaise: b.totalPaise });
  });

  it('hands over once both documents are approved', async () => {
    const agent = await loginAs('+919800000952', { approved: false });
    const staff = await staffAgent('+919800000953');
    const b = (await agent.post('/api/v1/bookings').set('Idempotency-Key', newKey()).send({ ...bookingBody('activa-125', window(492, 24)), payLater: true }).expect(201)).body.data.booking;
    await agent.put(`/api/v1/bookings/${b.id}/checkin`).send(CHECKIN).expect(200);
    await staff.post(`/api/v1/admin/bookings/${b.id}/desk-payment`).set('Idempotency-Key', newKey()).send({ method: 'UPI' }).expect(200);
    await sequelize.query(`UPDATE customer_documents SET status = 'VERIFIED' WHERE user_id = (SELECT user_id FROM bookings WHERE id = :id)`, { replacements: { id: b.id } });
    await staff.post(`/api/v1/admin/bookings/${b.id}/handover`).send(PICKUP).expect(201);
  });

  it('needs an email before paying online, and records news consent only when ticked', async () => {
    const agent = await loginAs('+919800000954');
    await sequelize.query(`UPDATE users SET email = NULL WHERE phone = '+919800000954'`);
    const b = (await agent.post('/api/v1/bookings').set('Idempotency-Key', newKey()).send({ ...bookingBody('activa-125', window(494, 24)), payLater: true }).expect(201)).body.data.booking;
    await agent.put(`/api/v1/bookings/${b.id}/checkin`).send(CHECKIN).expect(200);
    expect((await agent.post(`/api/v1/bookings/${b.id}/order`).expect(409)).body.error.code).toBe('EMAIL_REQUIRED');
    await agent.patch('/api/v1/me').send({ email: 'not-an-email' }).expect(422);
    expect((await agent.patch('/api/v1/me').send({ email: 'rider954@example.com', marketingOk: false }).expect(200)).body.data).toMatchObject({ email: 'rider954@example.com', marketingOk: false });
    expect((await agent.patch('/api/v1/me').send({ marketingOk: true }).expect(200)).body.data.marketingOk).toBe(true);
    await agent.post(`/api/v1/bookings/${b.id}/order`).expect(200);
  });
});

describe('bikes in maintenance (owner, 22 December 2026)', () => {
  it('keeps a model whose bikes are all in maintenance on the website, marked, and not bookable', async () => {
    const m = fixture.model['scram-440'];
    await sequelize.query(`UPDATE vehicles SET status = 'MAINT' WHERE vehicle_model_id = :m`, { replacements: { m } });
    try {
      await invalidate('fleet:');
      expect((await request(app).get('/api/v1/vehicle-models').expect(200)).body.data.map((x: any) => x.slug)).not.toContain('scram-440');
      const site = (await request(app).get('/api/v1/vehicle-models?include=maintenance').expect(200)).body.data;
      expect(site.find((x: any) => x.slug === 'scram-440')).toMatchObject({ units: 0, availability: 'MAINTENANCE' });
      expect((await request(app).get('/api/v1/vehicle-models/scram-440').expect(200)).body.data.availability).toBe('MAINTENANCE');
      const agent = await loginAs('+919800000960');
      expect((await agent.post('/api/v1/bookings').set('Idempotency-Key', newKey()).send({ ...bookingBody('scram-440', window(500, 24)), payLater: true }).expect(409)).body.error.code).toBe('NO_AVAILABILITY');

      await sequelize.query(`UPDATE vehicles SET status = 'RETIRED' WHERE vehicle_model_id = :m`, { replacements: { m } });
      await invalidate('fleet:');
      expect((await request(app).get('/api/v1/vehicle-models?include=maintenance').expect(200)).body.data.map((x: any) => x.slug)).not.toContain('scram-440');
      expect((await request(app).get('/api/v1/vehicle-models/scram-440').expect(200)).body.data.availability).toBe('RETIRED');
      await request(app).get('/api/v1/vehicle-models/no-such-bike').expect(404);
    } finally {
      await sequelize.query(`UPDATE vehicles SET status = 'ACTIVE' WHERE vehicle_model_id = :m`, { replacements: { m } });
      await invalidate('fleet:');
    }
  });
});
