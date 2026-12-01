const ROUND_CONSTANTS = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

function rotateRight(value: number, bits: number): number {
  return (value >>> bits) | (value << (32 - bits));
}

/** Synchronous SHA-256 of the exact UTF-16LE code units for browser, Worker and Node callers. */
export function sha256Utf16(source: string): string {
  const byteLength = source.length * 2;
  const buffer = new DataView(new ArrayBuffer(Math.ceil((byteLength + 9) / 64) * 64));
  for (let index = 0; index < source.length; index += 1) {
    buffer.setUint16(index * 2, source.charCodeAt(index), true);
  }
  buffer.setUint8(byteLength, 0x80);
  buffer.setUint32(buffer.byteLength - 8, Math.floor(byteLength / 0x20000000));
  buffer.setUint32(buffer.byteLength - 4, byteLength * 8);

  const hash = new Uint32Array([0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19]);
  const words = new Uint32Array(64);
  for (let offset = 0; offset < buffer.byteLength; offset += 64) {
    for (let index = 0; index < 16; index += 1) words[index] = buffer.getUint32(offset + index * 4);
    for (let index = 16; index < 64; index += 1) {
      const first = words[index - 15];
      const second = words[index - 2];
      const firstSigma = rotateRight(first, 7) ^ rotateRight(first, 18) ^ (first >>> 3);
      const secondSigma = rotateRight(second, 17) ^ rotateRight(second, 19) ^ (second >>> 10);
      words[index] = words[index - 16] + firstSigma + words[index - 7] + secondSigma;
    }
    let [a, b, c, d, e, f, g, h] = hash;
    for (let index = 0; index < 64; index += 1) {
      const firstSigma = rotateRight(e, 6) ^ rotateRight(e, 11) ^ rotateRight(e, 25);
      const choose = (e & f) ^ (~e & g);
      const first = h + firstSigma + choose + ROUND_CONSTANTS[index] + words[index];
      const secondSigma = rotateRight(a, 2) ^ rotateRight(a, 13) ^ rotateRight(a, 22);
      const majority = (a & b) ^ (a & c) ^ (b & c);
      h = g;
      g = f;
      f = e;
      e = (d + first) >>> 0;
      d = c;
      c = b;
      b = a;
      a = (first + secondSigma + majority) >>> 0;
    }
    const block = [a, b, c, d, e, f, g, h];
    for (let index = 0; index < hash.length; index += 1) hash[index] += block[index];
  }
  return 'sha256:' + Array.from(hash, value => value.toString(16).padStart(8, '0')).join('');
}
