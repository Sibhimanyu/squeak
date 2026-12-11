// A Duck's picture in Cliq: a round PNG in the Duck's own Pond colour, served at /cliq/duck/<rrggbb>.png. Cliq fetches
// `image` from a public https URL, and nothing here needs a font or an image library: a disc is a few lines of pixels.
const zlib = require("node:zlib");

const SIZE = 128;
const TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();
const crc32 = (buf) => {
  let c = 0xffffffff;
  for (const b of buf) c = TABLE[(c ^ b) & 255] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
};
const chunk = (type, data) => {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, "ascii"), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([len, body, crc]);
};

const cache = new Map();

/** The PNG bytes of a disc of `hex` (six hex digits) on a transparent ground, edge smoothed. */
function duckPng(hex) {
  const have = cache.get(hex);
  if (have) return have;
  const r = parseInt(hex.slice(0, 2), 16);
  const g = parseInt(hex.slice(2, 4), 16);
  const b = parseInt(hex.slice(4, 6), 16);
  const row = 1 + SIZE * 4;
  const raw = Buffer.alloc(row * SIZE);
  const mid = (SIZE - 1) / 2;
  const radius = SIZE / 2 - 2;
  for (let y = 0; y < SIZE; y++) {
    const at = y * row;
    raw[at] = 0;
    for (let x = 0; x < SIZE; x++) {
      const d = Math.hypot(x - mid, y - mid);
      const alpha = Math.max(0, Math.min(1, radius - d + 0.5));
      const o = at + 1 + x * 4;
      raw[o] = r;
      raw[o + 1] = g;
      raw[o + 2] = b;
      raw[o + 3] = Math.round(alpha * 255);
    }
  }
  const head = Buffer.alloc(13);
  head.writeUInt32BE(SIZE, 0);
  head.writeUInt32BE(SIZE, 4);
  head[8] = 8; // bit depth
  head[9] = 6; // RGBA
  const png = Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk("IHDR", head),
    chunk("IDAT", zlib.deflateSync(raw)),
    chunk("IEND", Buffer.alloc(0)),
  ]);
  if (cache.size > 200) cache.clear();
  cache.set(hex, png);
  return png;
}

module.exports = { duckPng };
