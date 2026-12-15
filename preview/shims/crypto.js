// Subconjunto de node:crypto usado pelo servidor
export class Buf extends Uint8Array {
  toString(enc) {
    if (enc === 'hex') return [...this].map(b => b.toString(16).padStart(2, '0')).join('');
    if (enc === 'base64url') return btoa(String.fromCharCode(...this)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
    return new TextDecoder().decode(this);
  }
  static from(s, enc) {
    if (enc === 'hex') return new Buf((s.match(/../g) || []).map(h => parseInt(h, 16)));
    return new Buf(typeof s === 'string' ? new TextEncoder().encode(s) : s);
  }
}
// SHA-256 síncrono (compacto)
const K = new Uint32Array([0x428a2f98,0x71374491,0xb5c0fbcf,0xe9b5dba5,0x3956c25b,0x59f111f1,0x923f82a4,0xab1c5ed5,0xd807aa98,0x12835b01,0x243185be,0x550c7dc3,0x72be5d74,0x80deb1fe,0x9bdc06a7,0xc19bf174,0xe49b69c1,0xefbe4786,0x0fc19dc6,0x240ca1cc,0x2de92c6f,0x4a7484aa,0x5cb0a9dc,0x76f988da,0x983e5152,0xa831c66d,0xb00327c8,0xbf597fc7,0xc6e00bf3,0xd5a79147,0x06ca6351,0x14292967,0x27b70a85,0x2e1b2138,0x4d2c6dfc,0x53380d13,0x650a7354,0x766a0abb,0x81c2c92e,0x92722c85,0xa2bfe8a1,0xa81a664b,0xc24b8b70,0xc76c51a3,0xd192e819,0xd6990624,0xf40e3585,0x106aa070,0x19a4c116,0x1e376c08,0x2748774c,0x34b0bcb5,0x391c0cb3,0x4ed8aa4a,0x5b9cca4f,0x682e6ff3,0x748f82ee,0x78a5636f,0x84c87814,0x8cc70208,0x90befffa,0xa4506ceb,0xbef9a3f7,0xc67178f2]);
function sha256(bytes) {
  const l = bytes.length, n = ((l + 9 + 63) >> 6) << 6, m = new Uint8Array(n);
  m.set(bytes); m[l] = 0x80;
  const dv = new DataView(m.buffer); dv.setUint32(n - 4, l * 8); dv.setUint32(n - 8, Math.floor(l / 0x20000000));
  const H = new Uint32Array([0x6a09e667,0xbb67ae85,0x3c6ef372,0xa54ff53a,0x510e527f,0x9b05688c,0x1f83d9ab,0x5be0cd19]);
  const W = new Uint32Array(64), r = (x, k) => (x >>> k) | (x << (32 - k));
  for (let o = 0; o < n; o += 64) {
    for (let i = 0; i < 16; i++) W[i] = dv.getUint32(o + i * 4);
    for (let i = 16; i < 64; i++) W[i] = (W[i-16] + (r(W[i-15],7) ^ r(W[i-15],18) ^ (W[i-15] >>> 3)) + W[i-7] + (r(W[i-2],17) ^ r(W[i-2],19) ^ (W[i-2] >>> 10))) >>> 0;
    let [a, b, c, d, e, f, g, h] = H;
    for (let i = 0; i < 64; i++) {
      const t1 = (h + (r(e,6) ^ r(e,11) ^ r(e,25)) + ((e & f) ^ (~e & g)) + K[i] + W[i]) >>> 0;
      const t2 = ((r(a,2) ^ r(a,13) ^ r(a,22)) + ((a & b) ^ (a & c) ^ (b & c))) >>> 0;
      h = g; g = f; f = e; e = (d + t1) >>> 0; d = c; c = b; b = a; a = (t1 + t2) >>> 0;
    }
    H[0] += a; H[1] += b; H[2] += c; H[3] += d; H[4] += e; H[5] += f; H[6] += g; H[7] += h;
  }
  const out = new Buf(32); const od = new DataView(out.buffer); H.forEach((v, i) => od.setUint32(i * 4, v)); return out;
}
// SHA-1 síncrono (para o HMAC da verificação em duas etapas)
function sha1(bytes) {
  const l = bytes.length, n = ((l + 9 + 63) >> 6) << 6, m = new Uint8Array(n);
  m.set(bytes); m[l] = 0x80;
  const dv = new DataView(m.buffer); dv.setUint32(n - 4, l * 8); dv.setUint32(n - 8, Math.floor(l / 0x20000000));
  let h0 = 0x67452301, h1 = 0xefcdab89, h2 = 0x98badcfe, h3 = 0x10325476, h4 = 0xc3d2e1f0;
  const W = new Uint32Array(80), r = (x, k) => (x << k) | (x >>> (32 - k));
  for (let o = 0; o < n; o += 64) {
    for (let i = 0; i < 16; i++) W[i] = dv.getUint32(o + i * 4);
    for (let i = 16; i < 80; i++) W[i] = r(W[i-3] ^ W[i-8] ^ W[i-14] ^ W[i-16], 1);
    let a = h0, b = h1, c = h2, d = h3, e = h4;
    for (let i = 0; i < 80; i++) {
      const [f, k] = i < 20 ? [(b & c) | (~b & d), 0x5a827999] : i < 40 ? [b ^ c ^ d, 0x6ed9eba1] : i < 60 ? [(b & c) | (b & d) | (c & d), 0x8f1bbcdc] : [b ^ c ^ d, 0xca62c1d6];
      const t = (r(a, 5) + f + e + k + W[i]) >>> 0;
      e = d; d = c; c = r(b, 30) >>> 0; b = a; a = t;
    }
    h0 = (h0 + a) >>> 0; h1 = (h1 + b) >>> 0; h2 = (h2 + c) >>> 0; h3 = (h3 + d) >>> 0; h4 = (h4 + e) >>> 0;
  }
  const out = new Buf(20); const od = new DataView(out.buffer); [h0, h1, h2, h3, h4].forEach((v, i) => od.setUint32(i * 4, v)); return out;
}
const bytesOf = x => typeof x === 'string' ? new TextEncoder().encode(x) : x;
export function randomBytes(n) { const b = new Buf(n); crypto.getRandomValues(b); return b; }
// Prévia: derivação simplificada (SHA-256 iterado) no lugar do scrypt
export function scryptSync(pin, salt, len) {
  let h = sha256(new Uint8Array([...bytesOf(String(pin)), ...salt]));
  for (let i = 0; i < 1000; i++) h = sha256(h);
  return new Buf(h.slice(0, len));
}
export function createHmac(alg, key) {
  const H = alg === 'sha1' ? sha1 : sha256, B = 64;
  let k = bytesOf(key); if (k.length > B) k = H(k);
  const pad = v => { const p = new Uint8Array(B); p.set(k); return p.map(x => x ^ v); };
  let data = new Uint8Array();
  return { update(t) { data = bytesOf(t); return this; },
           digest(enc) { const inner = H(new Uint8Array([...pad(0x36), ...data])); const out = H(new Uint8Array([...pad(0x5c), ...inner])); return enc ? out.toString(enc) : out; } };
}
export function createHash() { let data = new Uint8Array(); return { update(t) { data = bytesOf(t); return this; }, digest(enc) { return sha256(data).toString(enc); } }; }
export function timingSafeEqual(a, b) { if (a.length !== b.length) return false; let d = 0; for (let i = 0; i < a.length; i++) d |= a[i] ^ b[i]; return d === 0; }
export default { randomBytes, scryptSync, createHash, createHmac, timingSafeEqual };
