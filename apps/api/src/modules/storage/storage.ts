import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import { mkdir, readdir, readFile, rename, rm, stat, statfs, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { DeleteObjectCommand, GetObjectCommand, PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import type { Request } from 'express';
import type { PresignedUpload } from '@valleyride/shared';
import { env } from '../../config/env';

/** The API's public origin, used by the local driver to build its signed links. */
export const originOf = (req: Request) => `${req.protocol}://${req.get('host')}`;

/**
 * Private files (KYC documents, handover photos, rental slips, invoices), uploaded with 10-minute signed PUT links and
 * read through 5-minute signed GET links. `local` (the default, and production on the droplet) keeps them on disk
 * behind HMAC-signed /api/v1/files links; `s3` uses pre-signed S3 URLs.
 */
const UPLOAD_TTL = 10 * 60;
export const READ_TTL = 5 * 60;
export const LOCAL_DIR = path.resolve(__dirname, '../../../.uploads');

let s3: S3Client | undefined;
const client = () => (s3 ??= new S3Client({ region: env.AWS_REGION }));

const EXT: Record<string, string> = {
  'image/jpeg': 'jpg', 'image/png': 'png', 'image/heic': 'heic', 'application/pdf': 'pdf',
  'video/mp4': 'mp4', 'video/quicktime': 'mov', 'video/webm': 'webm', 'video/3gpp': '3gp',
};

export const newFileKey = (prefix: string, contentType: string) => `${prefix}/${randomUUID()}.${EXT[contentType] ?? 'bin'}`;

const sign = (op: string, key: string, exp: number) => createHmac('sha256', env.JWT_ACCESS_SECRET).update(`${op}:${key}:${exp}`).digest('hex');

export function verifyLocalSignature(op: 'put' | 'get', key: string, exp: number, sig: string) {
  if (!Number.isFinite(exp) || exp < Date.now() / 1000 || key.includes('..')) return false;
  const a = Buffer.from(sign(op, key, exp)); const b = Buffer.from(sig);
  return a.length === b.length && timingSafeEqual(a, b);
}

/** `origin` is the API's public origin, used only by the local driver. */
export async function presignPut(key: string, contentType: string, origin: string): Promise<PresignedUpload> {
  if (env.STORAGE_DRIVER === 'local') {
    const exp = Math.floor(Date.now() / 1000) + UPLOAD_TTL;
    const url = `${origin}/api/v1/files?key=${encodeURIComponent(key)}&exp=${exp}&sig=${sign('put', key, exp)}`;
    return { uploadUrl: url, fileKey: key, headers: { 'Content-Type': contentType }, expiresInSeconds: UPLOAD_TTL };
  }
  const cmd = new PutObjectCommand({ Bucket: env.S3_BUCKET_PRIVATE!, Key: key, ContentType: contentType, ServerSideEncryption: 'AES256' });
  const uploadUrl = await getSignedUrl(client(), cmd, { expiresIn: UPLOAD_TTL });
  return { uploadUrl, fileKey: key, headers: { 'Content-Type': contentType, 'x-amz-server-side-encryption': 'AES256' }, expiresInSeconds: UPLOAD_TTL };
}

/** `downloadAs` makes the link save the file under that name (letters, digits, dots, dashes and underscores only). */
export async function presignGet(key: string, origin: string, { ttl = READ_TTL, downloadAs }: { ttl?: number; downloadAs?: string } = {}) {
  if (env.STORAGE_DRIVER === 'local') {
    const exp = Math.floor(Date.now() / 1000) + ttl;
    return `${origin}/api/v1/files?key=${encodeURIComponent(key)}&exp=${exp}&sig=${sign('get', key, exp)}${downloadAs ? `&download=${encodeURIComponent(downloadAs)}` : ''}`;
  }
  return getSignedUrl(client(), new GetObjectCommand({
    Bucket: env.S3_BUCKET_PRIVATE!, Key: key, ResponseContentDisposition: downloadAs ? `attachment; filename="${downloadAs}"` : undefined,
  }), { expiresIn: ttl });
}

/** Server-side write (generated PDFs). */
export async function putObject(key: string, body: Buffer, contentType: string) {
  if (env.STORAGE_DRIVER === 'local') return localWrite(key, body);
  await client().send(new PutObjectCommand({ Bucket: env.S3_BUCKET_PRIVATE!, Key: key, Body: body, ContentType: contentType, ServerSideEncryption: 'AES256' }));
}

export async function localWrite(key: string, body: Buffer) {
  const file = path.join(LOCAL_DIR, key);
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, body);
}
export const localRead = (key: string) => readFile(path.join(LOCAL_DIR, key));

/** Free space the local driver never eats into: the disk is shared with the database and other apps. */
const DISK_RESERVE_BYTES = 5 * 1024 ** 3;

export async function hasRoomFor(bytes: number) {
  if (env.STORAGE_DRIVER !== 'local') return true;
  await mkdir(LOCAL_DIR, { recursive: true });
  const { bavail, bsize } = await statfs(LOCAL_DIR);
  return bavail * bsize - bytes > DISK_RESERVE_BYTES;
}

/** Writes a large upload as it arrives, so it never sits in memory. A broken upload leaves nothing behind. */
export async function putStream(key: string, body: Readable, contentType: string, length: number) {
  if (env.STORAGE_DRIVER !== 'local') {
    await client().send(new PutObjectCommand({ Bucket: env.S3_BUCKET_PRIVATE!, Key: key, Body: body, ContentLength: length, ContentType: contentType, ServerSideEncryption: 'AES256' }));
    return;
  }
  const file = path.join(LOCAL_DIR, key);
  await mkdir(path.dirname(file), { recursive: true });
  try {
    await pipeline(body, createWriteStream(`${file}.partial`));
    await rename(`${file}.partial`, file);
  } catch (err) {
    await rm(`${file}.partial`, { force: true });
    throw err;
  }
}

/** Deleting a file that is already gone is not an error. */
export async function deleteObject(key: string) {
  if (env.STORAGE_DRIVER === 'local') await rm(path.join(LOCAL_DIR, key), { force: true });
  else await client().send(new DeleteObjectCommand({ Bucket: env.S3_BUCKET_PRIVATE!, Key: key }));
}

/** Local driver: removes files under `prefix` last written before `before`, whatever the database says about them. */
export async function sweepLocal(prefix: string, before: Date) {
  if (env.STORAGE_DRIVER !== 'local') return 0;
  const dir = path.join(LOCAL_DIR, prefix);
  const entries = await readdir(dir, { recursive: true, withFileTypes: true }).catch((err: NodeJS.ErrnoException) => { if (err.code === 'ENOENT') return []; throw err; });
  let removed = 0;
  for (const e of entries) {
    if (!e.isFile()) continue;
    const file = path.join(e.parentPath, e.name);
    const s = await stat(file).catch(() => null);
    if (s && s.mtime < before) { await rm(file, { force: true }); removed += 1; }
  }
  return removed;
}
