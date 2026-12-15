'use strict';
/**
 * Verificação em duas etapas com aplicativo autenticador (Google Authenticator, Microsoft Authenticator, Aegis…).
 * TOTP (RFC 6238): HMAC-SHA1, 6 dígitos, passos de 30 s. Sem dependências.
 */
const crypto = require('node:crypto');

const STEP = 30, DIGITS = 6, WINDOW = 1;   // aceita o código anterior e o seguinte (relógio do celular adiantado/atrasado)
const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

function base32Encode(buf) {
  let bits = 0, value = 0, out = '';
  for (const byte of buf) {
    value = (value << 8) | byte; bits += 8;
    while (bits >= 5) { out += B32[(value >>> (bits - 5)) & 31]; bits -= 5; }
  }
  if (bits > 0) out += B32[(value << (5 - bits)) & 31];
  return out;
}
function base32Decode(str) {
  const clean = String(str).toUpperCase().replace(/[^A-Z2-7]/g, '');
  let bits = 0, value = 0;
  const out = [];
  for (const ch of clean) {
    value = (value << 5) | B32.indexOf(ch); bits += 5;
    if (bits >= 8) { out.push((value >>> (bits - 8)) & 255); bits -= 8; }
  }
  return Uint8Array.from(out);
}

const newSecret = () => base32Encode(crypto.randomBytes(20));

function hotp(secret, counter) {
  const msg = new Uint8Array(8);
  const dv = new DataView(msg.buffer);
  dv.setUint32(0, Math.floor(counter / 0x100000000)); dv.setUint32(4, counter >>> 0);
  const h = crypto.createHmac('sha1', base32Decode(secret)).update(msg).digest();
  const o = h[h.length - 1] & 15;
  const n = ((h[o] & 127) << 24) | (h[o + 1] << 16) | (h[o + 2] << 8) | h[o + 3];
  return String(n % 10 ** DIGITS).padStart(DIGITS, '0');
}
// comparação em tempo constante (sem depender de Buffer)
const sameText = (a, b) => { if (a.length !== b.length) return false; let d = 0; for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i); return d === 0; };
const stepAt = (ms = Date.now()) => Math.floor(ms / 1000 / STEP);
const codeAt = (secret, ms = Date.now()) => hotp(secret, stepAt(ms));

/**
 * Confere o código. Devolve o passo usado (para impedir reaproveitar o mesmo código) ou null.
 * @param {number} lastStep passo do último código aceito para esta conta
 */
function verify(secret, code, lastStep = 0, ms = Date.now()) {
  const c = String(code ?? '').replace(/\s/g, '');
  if (!/^\d{6}$/.test(c) || !secret) return null;
  const now = stepAt(ms);
  for (let d = -WINDOW; d <= WINDOW; d++) {
    const st = now + d;
    if (st <= lastStep) continue;
    if (sameText(hotp(secret, st), c)) return st;
  }
  return null;
}

/** Endereço que o aplicativo autenticador lê pelo QR code. */
const otpauthUrl = (secret, account, issuer = 'Pastorale') =>
  `otpauth://totp/${encodeURIComponent(issuer)}:${encodeURIComponent(account)}?secret=${secret}&issuer=${encodeURIComponent(issuer)}&algorithm=SHA1&digits=${DIGITS}&period=${STEP}`;

/* ---- códigos de recuperação (celular perdido): uso único, guardados só como hash ---- */
const sha = s => crypto.createHash('sha256').update(s).digest('hex');
const normRecovery = c => String(c ?? '').toLowerCase().replace(/[^a-z0-9]/g, '');
function newRecoveryCodes(n = 8) {
  const codes = Array.from({ length: n }, () => {
    const s = crypto.randomBytes(5).toString('hex');   // 10 caracteres
    return `${s.slice(0, 5)}-${s.slice(5)}`;
  });
  return { codes, hashes: codes.map(c => sha(normRecovery(c))) };
}
/** Devolve a lista de hashes sem o código usado, ou null se o código não vale. */
function useRecoveryCode(hashes, code) {
  const h = sha(normRecovery(code));
  if (normRecovery(code).length !== 10 || !hashes.includes(h)) return null;
  return hashes.filter(x => x !== h);
}

module.exports = { newSecret, verify, codeAt, otpauthUrl, newRecoveryCodes, useRecoveryCode, base32Encode, base32Decode, hotp };
