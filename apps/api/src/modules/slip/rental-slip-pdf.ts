import path from 'node:path';
import PDFDocument from 'pdfkit';
import QRCode from 'qrcode';
import { PAPER_LABEL, RENTAL_TERMS } from '@valleyride/shared';
import { formatIST } from '../../utils/dates';
import type { SlipData } from './slip.service';

/**
 * The client's paper slip ("Rental / Helmet & Bike Security Receipt"), filled in by the system: one A4 page.
 * Fonts are bundled (assets/fonts, open licence) because pdfkit's built-in fonts have no ₹ sign.
 */
const FONTS = path.resolve(__dirname, '../../../assets/fonts');
const F = { brand: 'brand', label: 'label', text: 'text', bold: 'bold' } as const;

const W = 595.28, H = 841.89;
const L = 36, R = W - 36;               // inner content edges
const INK = '#111111', MUTED = '#5c5f63', LINE = '#222222';
const GREEN = '#1f7a3a', GREEN_TINT = '#e8f5ec', BLUE = '#1f3f8f';

const dash = '—';
const date = (d: Date) => formatIST(d, { day: '2-digit', month: '2-digit', year: 'numeric' });
const time = (d: Date) => formatIST(d, { hour: 'numeric', minute: '2-digit', hour12: true }).toUpperCase();
const dateTime = (d: Date) => `${date(d)}, ${time(d)}`;
const inr = (paise: number) => `₹${(paise / 100).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const phone = (p: string | null) => (p ? p.replace(/^\+91(\d{5})(\d{5})$/, '+91 $1 $2') : null);

type Doc = PDFKit.PDFDocument;

/** Shrinks the font until the text fits the width. */
function fit(doc: Doc, text: string, font: string, size: number, width: number, min = 5.5) {
  let s = size;
  doc.font(font);
  while (s > min && doc.fontSize(s).widthOfString(text) > width) s -= 0.25;
  return s;
}

function pill(doc: Doc, text: string, cx: number, y: number, size = 14, padX = 14, h = 21) {
  doc.font(F.label).fontSize(size);
  const w = doc.widthOfString(text) + padX * 2;
  doc.roundedRect(cx - w / 2, y, w, h, h / 2).fill(INK);
  doc.fillColor('#ffffff').text(text, cx - w / 2, y + (h - size) / 2 + 1, { width: w, align: 'center', lineBreak: false });
  doc.fillColor(INK);
}

/** "LABEL: value____" on one underline, the slip's field style. */
function field(doc: Doc, label: string, value: string | null | undefined, x: number, y: number, width: number) {
  doc.font(F.label).fontSize(11).fillColor(INK);
  const lw = doc.widthOfString(`${label}:`);
  doc.text(`${label}:`, x, y, { lineBreak: false });
  const vx = x + lw + 4, vw = width - lw - 4;
  const v = value && value.trim() ? value : dash;
  const s = fit(doc, v, F.text, 8.5, vw - 2);
  if (doc.font(F.text).fontSize(s).widthOfString(v) <= vw - 2) {
    doc.text(v, vx + 1, y + 1.5 + (8.5 - s) / 2, { width: vw - 2, lineBreak: false });
  } else {
    // Too long for one line even small (e.g. several return charges): two lines, both above the underline.
    doc.fontSize(5.8).text(v, vx + 1, y - 5, { width: vw - 2, height: 18, lineGap: -0.8 });
  }
  doc.moveTo(vx, y + 12).lineTo(x + width, y + 12).lineWidth(0.6).strokeColor(LINE).stroke();
}

/** A boxed section of two columns, `rows` pairs of [label, value]. Returns the bottom edge. */
function section(doc: Doc, title: string, top: number, rows: [string, string | null | undefined][][]) {
  const rowH = 18.5, boxTop = top + 12, boxH = rows.length * rowH + 7, mid = W / 2;
  doc.rect(L, boxTop, R - L, boxH).lineWidth(0.9).strokeColor(LINE).stroke();
  doc.moveTo(mid, boxTop).lineTo(mid, boxTop + boxH).stroke();
  pill(doc, title, W / 2, top);
  rows.forEach((row, i) => {
    const y = boxTop + 9 + i * rowH;
    const [left, right] = row;
    if (left) field(doc, left[0], left[1], L + 8, y, mid - L - 16);
    if (right) field(doc, right[0], right[1], mid + 8, y, R - mid - 16);
  });
  return boxTop + boxH;
}

function sealBox(doc: Doc, x: number, y: number, w: number, h: number, color: string, lines: { head: string; name: string; rest: string[] }, reserveRight = 0) {
  doc.roundedRect(x, y, w, h, 7).lineWidth(1.4).strokeColor(color).stroke();
  doc.roundedRect(x + 3, y + 3, w - 6, h - 6, 5).lineWidth(0.5).strokeColor(color).stroke();
  // tick badge
  doc.circle(x + 15, y + 16, 7).fill(color);
  doc.moveTo(x + 11.5, y + 16).lineTo(x + 14, y + 18.6).lineTo(x + 18.6, y + 13).lineWidth(1.4).strokeColor('#ffffff').stroke();
  doc.fillColor(color).font(F.bold).fontSize(6.5).text(lines.head, x + 27, y + 9, { lineBreak: false });
  const ns = fit(doc, lines.name, F.bold, 9, w - 34 - reserveRight);
  doc.fillColor(INK).font(F.bold).fontSize(ns).text(lines.name, x + 27, y + 17, { lineBreak: false });
  doc.font(F.text).fontSize(5.6).fillColor(MUTED);
  lines.rest.forEach((t, i) => doc.text(t, x + 9, y + 31 + i * 7, { width: w - 18 - (i < 3 ? reserveRight : 0), lineBreak: false, ellipsis: true }));
  doc.fillColor(INK);
}

export async function rentalSlipPdf(s: SlipData): Promise<Buffer> {
  const qr = await QRCode.toBuffer(s.staffSeal.verifyUrl, { margin: 0, width: 160, errorCorrectionLevel: 'M' });
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({ size: 'A4', margin: 0, info: { Title: `Rental slip ${s.code}`, Author: 'Valley Ride' } });
    const chunks: Buffer[] = [];
    doc.on('data', (c: Buffer) => chunks.push(c));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);
    doc.registerFont(F.brand, path.join(FONTS, 'AlfaSlabOne-Regular.ttf'));
    doc.registerFont(F.label, path.join(FONTS, 'BebasNeue-Regular.ttf'));
    doc.registerFont(F.text, path.join(FONTS, 'NotoSans-Regular.ttf'));
    doc.registerFont(F.bold, path.join(FONTS, 'NotoSans-Bold.ttf'));

    doc.rect(24, 24, W - 48, H - 48).lineWidth(1.1).strokeColor(LINE).stroke();

    // Header
    doc.fillColor(INK).font(F.label).fontSize(14).text('S.NO.', L + 4, 44, { lineBreak: false });
    doc.font(F.bold).fontSize(10.5).text(s.slipNo ? String(s.slipNo).padStart(6, '0') : dash, L + 4, 59, { lineBreak: false });
    doc.font(F.brand).fontSize(36).text('VALLEY RIDE', 0, 36, { width: W, align: 'center', lineBreak: false });
    doc.moveTo(W / 2 - 128, 84).lineTo(W / 2 + 128, 84).lineWidth(1.2).strokeColor(LINE).stroke();
    doc.font(F.label).fontSize(14).text('MOB: 9762697523', R - 120, 44, { width: 116, align: 'right', lineBreak: false });
    doc.fontSize(12).text('TWO WHEELER RENTAL  |  WWW.VALLEYRIDE.IN', 0, 91, { width: W, align: 'center', lineBreak: false });
    pill(doc, 'RENTAL / HELMET & BIKE SECURITY RECEIPT', W / 2, 108, 15, 16, 24);

    // Date · status · booking ref
    field(doc, 'DATE.', date(s.issuedAt), L + 4, 146, 170);
    doc.font(F.bold).fontSize(6.5);
    const sw = doc.widthOfString(s.statusLabel) + 22;
    doc.roundedRect(W / 2 - sw / 2, 143, sw, 14, 7).fill(s.stage === 'RETURNED' ? '#eeeeee' : GREEN_TINT);
    doc.circle(W / 2 - sw / 2 + 8, 150, 2).fill(s.stage === 'RETURNED' ? MUTED : GREEN);
    doc.fillColor(s.stage === 'RETURNED' ? MUTED : GREEN).text(s.statusLabel, W / 2 - sw / 2 + 13, 146.5, { lineBreak: false });
    field(doc, 'BOOKING REF.', s.code, R - 190, 146, 186);

    const c = s.customer, v = s.vehicle, r = s.rental;
    let y = section(doc, 'CUSTOMER DETAILS', 172, [
      [['NAME', c.name], ['MOBILE NO', phone(c.mobile)]],
      [["FATHER'S NAME", c.fatherName], ['WHATSAPP NO', phone(c.whatsapp)]],
      [['PERMANENT ADDRESS', c.address], ['PLACE OF ARRIVAL', c.arrivingFrom]],
      [['HOTEL/STAY NAME', c.stayName], ['ROOM NO', c.roomNo]],
      [['PLACE TO GO / DESTINATION', c.destination], ['EMERGENCY CONTACT', c.emergency]],
      [[c.idLabel.toUpperCase(), c.idNumber], ['DRIVING LICENCE NO', c.dlNumber]],
    ]);
    y = section(doc, 'VEHICLE DETAILS', y + 10, [
      [['VEHICLE TYPE', v.type], ['MODEL', v.model]],
      [['REGISTRATION NO', v.registrationNo], ['COLOUR', v.colour]],
      [['STARTING KM', v.startKm == null ? null : `${v.startKm.toLocaleString('en-IN')} km`], ['KM INCLUDED', `${v.kmIncluded.toLocaleString('en-IN')} km · then ${inr(v.extraKmPaise).replace('.00', '')}/km`]],
      [['HELMET(S) ISSUED', v.helmetsIssued == null ? null : String(v.helmetsIssued)], ['PAPERS GIVEN', v.papers == null ? null : v.papers.length ? v.papers.map((p) => PAPER_LABEL[p]).join(', ') : 'None']],
    ]);
    y = section(doc, 'RENTAL & PAYMENT DETAILS', y + 10, [
      [['PICKUP DATE & TIME', dateTime(r.pickupAt)], ['RETURN DATE & TIME', dateTime(r.returnAt)]],
      [['GIVING TIME', r.givenAt ? time(r.givenAt) : null], ['ACTUAL RETURN TIME', r.returnedAt ? dateTime(r.returnedAt) : null]],
      [['RENT PER DAY', `${inr(r.pricePerDayPaise)} (incl. GST)`], ['NO. OF DAYS/HOURS', `${r.days} ${r.days === 1 ? 'day' : 'days'}`]],
      [['RENTAL AMOUNT', `${inr(r.rentPaise)} (incl. GST)`], ['SECURITY DEPOSIT', `${inr(r.depositPaise)} (refundable)`]],
      [['ADVANCE PAID', r.advancePaidPaise ? `${inr(r.advancePaidPaise)} · ${r.advanceNote}` : null], ['BALANCE/OTHER CHARGES', r.balance]],
    ]);

    // Terms
    y += 9;
    doc.fillColor(INK).font(F.bold).fontSize(7.5).text('IMPORTANT TERMS & CONDITIONS', L + 2, y);
    y += 11;
    doc.font(F.text).fontSize(6.5);
    RENTAL_TERMS.forEach((t, i) => {
      doc.text(`${i + 1}.`, L + 2, y, { width: 12, lineBreak: false });
      doc.text(t.text, L + 15, y, { width: R - L - 17 });
      y = doc.y + 0.6;
    });
    doc.fillColor(MUTED).fontSize(6).text(
      `Terms version ${s.terms.version}${s.terms.acceptedAt ? `, accepted at checkout on ${dateTime(s.terms.acceptedAt)}` : ''}.${s.video ? ` ${s.video}.` : ''}`,
      L + 2, y + 1, { width: R - L - 4 });

    // Signatures
    const sy = Math.max(doc.y + 8, 688), bw = 158, bh = 58, gap = (R - L - bw * 3) / 2;
    const xs = [L, L + bw + gap, L + 2 * (bw + gap)] as const;
    if (s.customerSeal) {
      sealBox(doc, xs[0], sy, bw, bh, BLUE, {
        head: 'DIGITALLY SIGNED BY', name: s.customerSeal.name,
        rest: [s.customerSeal.idLine ?? '', s.customerSeal.methodLine, `${dateTime(s.customerSeal.at)} IST`].filter(Boolean),
      });
    } else {
      doc.font(F.text).fontSize(6.5).fillColor(MUTED).text('Signed digitally by the rider at pickup', xs[0], sy + 26, { width: bw, align: 'center' });
    }
    sealBox(doc, xs[1], sy, bw, bh, GREEN, {
      head: 'DIGITALLY SIGNED BY', name: 'Admin – Valley Ride',
      rest: [`${dateTime(s.staffSeal.at)} IST`, s.staffSeal.handedOverBy ? `ID checked, handed over by ${s.staffSeal.handedOverBy}` : 'Issued on payment', `Seal ${s.staffSeal.sealId}`],
    }, 40);
    doc.image(qr, xs[1] + bw - 44, sy + 6, { width: 38 });
    doc.font(F.text).fontSize(4.6).fillColor(MUTED).text('Scan to verify', xs[1] + bw - 46, sy + 46, { width: 42, align: 'center', lineBreak: false });
    if (s.inspection) {
      sealBox(doc, xs[2], sy, bw, bh, INK, {
        head: 'RETURN INSPECTED BY', name: s.inspection.by ? `${s.inspection.by} – Valley Ride` : 'Valley Ride',
        rest: [`${dateTime(s.inspection.at)} IST`, s.inspection.owedPaise ? `${inr(s.inspection.owedPaise)} due from the rider` : `Deposit refund ${inr(s.inspection.refundPaise)}`],
      });
    } else {
      doc.font(F.text).fontSize(6.5).fillColor(MUTED).text('Completed by staff when the vehicle is returned', xs[2] + 10, sy + 26, { width: bw - 20, align: 'center' });
    }
    doc.fillColor(INK).lineWidth(0.8).strokeColor(LINE);
    ['CUSTOMER SIGNATURE', 'RENTAL STAFF SIGNATURE', 'RETURN INSPECTION'].forEach((t, i) => {
      doc.moveTo(xs[i]!, sy + bh + 6).lineTo(xs[i]! + bw, sy + bh + 6).stroke();
      doc.font(F.label).fontSize(12).text(t, xs[i]!, sy + bh + 10, { width: bw, align: 'center', lineBreak: false });
    });

    doc.font(F.label).fontSize(12.5).text('HAVE A NICE JOURNEY - THANK YOU FOR CHOOSING VALLEY RIDE !', 0, 789, { width: W, align: 'center', lineBreak: false });
    doc.font(F.text).fontSize(5.4).fillColor(MUTED).text(
      `Generated ${dateTime(s.issuedAt)} IST · Verify at valleyride.in/slip/${s.code} · This slip is not a GST tax invoice; the tax invoice is in My bookings.`,
      0, 804, { width: W, align: 'center', lineBreak: false });
    doc.end();
  });
}
