import { createHmac, randomUUID } from 'node:crypto';
import request from 'supertest';
import { QueryTypes } from 'sequelize';
import { app } from '../../src/app';
import { sequelize } from '../../src/db';

export const TEST_PASSWORD = 'correct-horse-1';

/** Logs in with a given password, e.g. a temporary one from staff. */
export async function loginWith(phone: string, password: string) {
  const agent = request.agent(app);
  await agent.post('/api/v1/auth/login').send({ phone, password }).expect(200);
  return agent;
}

/**
 * Signs a customer up (or back in) through the real password flow and returns an agent that carries the cookies.
 * New riders get an email, and a licence and an Aadhaar on file, approved by staff (`approved: false`: waiting for
 * review); pass `{ documents: false }` to test without them.
 */
export async function loginAs(phone: string, { documents = true, approved = true }: { documents?: boolean; approved?: boolean } = {}) {
  const agent = request.agent(app);
  const reg = await agent.post('/api/v1/auth/register').send({ phone, password: TEST_PASSWORD });
  if (reg.status !== 201) await agent.post('/api/v1/auth/login').send({ phone, password: TEST_PASSWORD }).expect(200);
  else if (documents) {
    await sequelize.query(`UPDATE users SET email = 'rider' || right(phone, 10) || '@example.com' WHERE phone = :phone`, { replacements: { phone } });
    await sequelize.query(`INSERT INTO customer_documents (user_id, type, number_masked, number, file_key, status)
      SELECT u.id, d.type::enum_customer_documents_type, d.masked, d.num, 'kyc/' || u.id || '/' || lower(d.type) || '.jpg', :status FROM users u,
        (VALUES ('DL', '••••2345', 'UK0720190012345'), ('AADHAAR', '••••4823', NULL)) AS d(type, masked, num)
      WHERE u.phone = :phone`, { replacements: { phone, status: approved ? 'VERIFIED' : 'PENDING' } });
  }
  return agent;
}

export async function ids() {
  const models = await sequelize.query<{ id: string; slug: string }>('SELECT id, slug FROM vehicle_models', { type: QueryTypes.SELECT });
  // Production has a single pickup point; one-way tests need a second, so add a test-only one.
  await sequelize.query(`INSERT INTO locations (name, city, address, open_hours, is_active)
    SELECT 'Test · Second point', 'Dehradun', 'Test address', '{"mon-sun":"08:00-20:00"}', true
    WHERE NOT EXISTS (SELECT 1 FROM locations WHERE name = 'Test · Second point')`);
  const locations = await sequelize.query<{ id: string; name: string }>(
    "SELECT id, name FROM locations WHERE is_active AND name <> 'Test · Solo hub' ORDER BY name = 'Dehradun · Dorm Hub' DESC, name", { type: QueryTypes.SELECT });
  // The real fleet keeps several units of every model at Dorm Hub. Tests about the last free unit use a test hub that
  // holds exactly one Himalayan 450 and one Hunter 350.
  await sequelize.query(`INSERT INTO locations (name, city, address, open_hours, is_active)
    SELECT 'Test · Solo hub', 'Dehradun', 'Test address', '{"mon-sun":"08:00-20:00"}', true
    WHERE NOT EXISTS (SELECT 1 FROM locations WHERE name = 'Test · Solo hub')`);
  await sequelize.query(`INSERT INTO vehicles (vehicle_model_id, registration_no, home_location_id, odometer_km)
    SELECT m.id, 'TEST SOLO ' || upper(left(m.slug, 3)), l.id, 0 FROM vehicle_models m, locations l
    WHERE m.slug IN ('himalayan-450', 'hunter-350') AND l.name = 'Test · Solo hub'
    ON CONFLICT (registration_no) DO NOTHING`);
  const [solo] = await sequelize.query<{ id: string }>("SELECT id FROM locations WHERE name = 'Test · Solo hub'", { type: QueryTypes.SELECT });
  return { model: Object.fromEntries(models.map((m) => [m.slug, m.id])), locations: locations.map((l) => l.id), soloHub: solo!.id };
}

/** A rental window `daysAhead` days from now, `hours` long, so each test can use a window nobody else books. */
export function window(daysAhead: number, hours = 48) {
  const startAt = new Date(Date.now() + daysAhead * 86_400_000);
  startAt.setUTCHours(3, 30, 0, 0);
  return { startAt: startAt.toISOString(), endAt: new Date(startAt.getTime() + hours * 3_600_000).toISOString() };
}

export const newKey = () => `test-${randomUUID()}`;

export function signWebhook(body: object) {
  const raw = JSON.stringify(body);
  return { raw, signature: createHmac('sha256', 'whsec_test').update(raw).digest('hex') };
}

export { app, request };
