import { z } from 'zod';

const csv = z.string().transform((s) => s.split(',').map((x) => x.trim()).filter(Boolean));

const schema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().default(4000),
  DATABASE_URL: z.string().url(),
  // Disable only on the private Docker network; managed databases keep verified TLS.
  DATABASE_SSL: z.enum(['true', 'false']).optional(),
  /** Connections per process. The production VPS shares one PostgreSQL (default max_connections 100) between five apps. */
  DATABASE_POOL_MAX: z.coerce.number().int().min(1).default(10),
  REDIS_URL: z.string().url(),
  /** Signs access JWTs (and local dev file links). Refresh tokens are opaque random values, so they need no secret. */
  JWT_ACCESS_SECRET: z.string().min(8),
  CORS_ORIGINS: csv,
  RAZORPAY_KEY_ID: z.string().default(''),
  RAZORPAY_KEY_SECRET: z.string().default(''),
  RAZORPAY_WEBHOOK_SECRET: z.string().default(''),
  WHATSAPP_API_TOKEN: z.string().optional(),
  /** WhatsApp Cloud API sender (Meta Business > WhatsApp > API setup). */
  WHATSAPP_PHONE_NUMBER_ID: z.string().optional(),
  /** smtp:// URL. Local: Mailpit (docker compose). Production: the AWS SES SMTP endpoint in ap-south-1. */
  SMTP_URL: z.string().default('smtp://localhost:1025'),
  MAIL_FROM: z.string().default('Valley Ride <no-reply@valleyride.in>'),
  /** Staff inbox for fleet and money alerts (document expiry, late repayments). */
  OPS_EMAIL: z.preprocess((v) => v === '' ? undefined : v, z.string().email().optional()),
  /** Phase 4 safeguard: recording investments and investor onboarding stay off until legal and CA sign-off. */
  CAPITAL_PORTAL_ENABLED: z.enum(['true', 'false']).default('false').transform((v) => v === 'true'),
  AWS_REGION: z.string().default('ap-south-1'),
  /**
   * Private files (KYC, handover photos, rental slips, invoices). `local` keeps them in apps/api/.uploads, which in
   * production is a Docker volume on the server; `s3` uses S3_BUCKET_PRIVATE.
   */
  STORAGE_DRIVER: z.enum(['s3', 'local']).default('local'),
  S3_BUCKET_PRIVATE: z.string().optional(),
  SENTRY_DSN: z.string().optional(),
  TZ_DISPLAY: z.string().default('Asia/Kolkata'),
  /** e.g. .valleyride.in, so cookies set by api.valleyride.in reach the Next.js middleware on valleyride.in. */
  COOKIE_DOMAIN: z.string().optional(),
  /** The website, for links printed on documents (the rental slip's QR code). */
  SITE_URL: z.string().url().default('https://valleyride.in'),
  /**
   * Ed25519 seed (32 bytes, base64) for the "Digitally signed by Admin – Valley Ride" seal on rental slips:
   * openssl rand -base64 32. Without it the seal key is derived from JWT_ACCESS_SECRET, so it still survives restarts.
   */
  SLIP_SIGNING_KEY: z.string().optional(),
});

const parsed = schema.safeParse(process.env);
if (!parsed.success) {
  console.error('Invalid environment variables:', parsed.error.flatten().fieldErrors);
  process.exit(1);
}

export const env = {
  ...parsed.data,
  DATABASE_SSL: parsed.data.DATABASE_SSL ? parsed.data.DATABASE_SSL === 'true' : parsed.data.NODE_ENV === 'production',
};
if (env.STORAGE_DRIVER === 's3' && !env.S3_BUCKET_PRIVATE) {
  console.error('STORAGE_DRIVER=s3 needs S3_BUCKET_PRIVATE');
  process.exit(1);
}
if (env.NODE_ENV === 'production' && (env.JWT_ACCESS_SECRET.length < 32 || /change-me|REPLACE_/i.test(env.JWT_ACCESS_SECRET))) {
  console.error('JWT_ACCESS_SECRET must be a random value of at least 32 characters in production (openssl rand -hex 32)');
  process.exit(1);
}
export type Env = typeof env;
