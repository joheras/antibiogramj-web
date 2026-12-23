// ZIP files without compression (the images already are), made of Blob parts: neither writing nor reading needs the
// whole file in memory. With the ZIP64 fields, so there is no limit of 4 GB or 65,535 files. Any ZIP program opens
// them, and files zipped again by one (deflate) can be read. No DOM: scripts/test-backup.mts runs it in Node.

export interface ZipEntry { name: string; data: Blob }
/** A file inside a ZIP. ``read`` checks that it is not damaged. */
export interface ZipFile { name: string; read(type?: string): Promise<Blob> }

export class ZipError extends Error {}

const TABLE = Uint32Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});

export function crc32(bytes: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) c = TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

const MAX32 = 0xffffffff, MAX16 = 0xffff;

/** Little-endian record: [bytes, value] pairs (sizes and offsets are exact up to 2^53). */
function record(...fields: [2 | 4 | 8, number][]): Uint8Array {
  const v = new DataView(new ArrayBuffer(fields.reduce((n, [b]) => n + b, 0)));
  let at = 0;
  for (const [bytes, value] of fields) {
    if (bytes === 2) v.setUint16(at, value, true);
    else if (bytes === 4) v.setUint32(at, value, true);
    else v.setBigUint64(at, BigInt(value), true);
    at += bytes;
  }
  return new Uint8Array(v.buffer);
}

const bytesOf = async (b: Blob) => new Uint8Array(await b.arrayBuffer());

/** ``limit``: offset from which the ZIP64 fields are used (smaller in the tests). */
export async function writeZip(entries: AsyncIterable<ZipEntry> | Iterable<ZipEntry>, limit = MAX32): Promise<Blob> {
  const parts: BlobPart[] = [], central: BlobPart[] = [];
  let offset = 0, count = 0, centralSize = 0;
  const DATE = 0x21; // 1 January 1980: the dates are inside the backup
  for await (const { name, data } of entries) {
    if (data.size >= MAX32) throw new ZipError(`${name} is too large`);
    const crc = crc32(await bytesOf(data)), n = new TextEncoder().encode(name);
    const common: [2 | 4, number][] = [[2, 0x0800], [2, 0], [2, 0], [2, DATE], [4, crc], [4, data.size], [4, data.size], [2, n.length]];
    const local = record([4, 0x04034b50], [2, 20], ...common, [2, 0]);
    parts.push(local, n, data);
    const far = offset >= limit;
    const extra = far ? record([2, 1], [2, 8], [8, offset]) : new Uint8Array(0);
    const c = record([4, 0x02014b50], [2, far ? 45 : 20], [2, far ? 45 : 20], ...common, [2, extra.length], [2, 0], [2, 0], [2, 0], [4, 0], [4, far ? MAX32 : offset]);
    central.push(c, n, extra);
    offset += local.length + n.length + data.size;
    centralSize += c.length + n.length + extra.length;
    count++;
  }
  const end: BlobPart[] = [];
  const big = offset >= limit || count >= MAX16;
  if (big) {
    end.push(record([4, 0x06064b50], [8, 44], [2, 45], [2, 45], [4, 0], [4, 0], [8, count], [8, count], [8, centralSize], [8, offset]),
      record([4, 0x07064b50], [4, 0], [8, offset + centralSize], [4, 1]));
  }
  end.push(record([4, 0x06054b50], [2, 0], [2, 0], [2, big ? MAX16 : count], [2, big ? MAX16 : count],
    [4, big ? MAX32 : centralSize], [4, big ? MAX32 : offset], [2, 0]));
  return new Blob([...parts, ...central, ...end], { type: "application/zip" });
}

export async function isZip(file: Blob): Promise<boolean> {
  const b = await bytesOf(file.slice(0, 4));
  return b.length === 4 && b[0] === 0x50 && b[1] === 0x4b && b[2] === 3 && b[3] === 4;
}

const DAMAGED = "The file is incomplete or damaged";

export async function readZip(file: Blob): Promise<Map<string, ZipFile>> {
  const view = async (from: number, to: number) => {
    if (from < 0 || to > file.size || from > to) throw new ZipError(DAMAGED);
    return new DataView(await file.slice(from, to).arrayBuffer());
  };
  const u64 = (v: DataView, at: number) => Number(v.getBigUint64(at, true));
  const tailStart = Math.max(0, file.size - 22 - MAX16);
  const tail = await view(tailStart, file.size);
  let e = tail.byteLength - 22;
  while (e >= 0 && tail.getUint32(e, true) !== 0x06054b50) e--;
  if (e < 0) throw new ZipError(DAMAGED);
  let count = tail.getUint16(e + 10, true), size = tail.getUint32(e + 12, true), start = tail.getUint32(e + 16, true);
  if (count === MAX16 || size === MAX32 || start === MAX32) {
    const at = tailStart + e;
    const locator = await view(at - 20, at);
    if (locator.getUint32(0, true) === 0x07064b50) {
      const z = u64(locator, 8), end = await view(z, z + 56);
      if (end.getUint32(0, true) !== 0x06064b50) throw new ZipError(DAMAGED);
      [count, size, start] = [u64(end, 32), u64(end, 40), u64(end, 48)];
    }
  }
  const dir = await view(start, start + size);
  const files = new Map<string, ZipFile>();
  try {
    for (let i = 0, at = 0; i < count; i++) {
      if (dir.getUint32(at, true) !== 0x02014b50) throw new ZipError(DAMAGED);
      const method = dir.getUint16(at + 10, true), crc = dir.getUint32(at + 16, true);
      let packed = dir.getUint32(at + 20, true), full = dir.getUint32(at + 24, true), offset = dir.getUint32(at + 42, true);
      const n = dir.getUint16(at + 28, true), x = dir.getUint16(at + 30, true), c = dir.getUint16(at + 32, true);
      const name = new TextDecoder().decode(new Uint8Array(dir.buffer, at + 46, n));
      for (let p = at + 46 + n, stop = p + x; p + 4 <= stop; p += 4 + dir.getUint16(p + 2, true)) {
        if (dir.getUint16(p, true) !== 1) continue;
        let q = p + 4; // only the fields that do not fit, in this order
        if (full === MAX32) { full = u64(dir, q); q += 8; }
        if (packed === MAX32) { packed = u64(dir, q); q += 8; }
        if (offset === MAX32) offset = u64(dir, q);
      }
      at += 46 + n + x + c;
      files.set(name, {
        name,
        async read(type = "") {
          const h = await view(offset, offset + 30);
          if (h.getUint32(0, true) !== 0x04034b50) throw new ZipError(DAMAGED);
          const from = offset + 30 + h.getUint16(26, true) + h.getUint16(28, true);
          if (from + packed > file.size) throw new ZipError(DAMAGED);
          let data = file.slice(from, from + packed, type);
          if (method === 8) {
            try {
              data = new Blob([await new Response(data.stream().pipeThrough(new DecompressionStream("deflate-raw"))).arrayBuffer()], { type });
            } catch { throw new ZipError(DAMAGED); }
          } else if (method !== 0) throw new ZipError("The ZIP file uses an unknown compression");
          if (data.size !== full || crc32(await bytesOf(data)) !== crc) throw new ZipError(DAMAGED);
          return data;
        },
      });
    }
  } catch (err) {
    throw err instanceof RangeError ? new ZipError(DAMAGED) : err;
  }
  return files;
}
