// Checks the backup files (src/browser/backupFile.ts, zip.ts): both formats, hundreds of plates, damaged files and
// the ZIP64 fields of files over 4 GB (forced on small ones).
//   node --experimental-strip-types --no-warnings scripts/test-backup.mts
import assert from "node:assert/strict";
import { constants } from "node:buffer";
import { deflateRawSync } from "node:zlib";
import { backupExtension, openBackup, toDataUrl, writeBackup } from "../src/browser/backupFile.ts";
import { crc32, readZip, writeZip } from "../src/browser/zip.ts";

let n = 0;
async function test(name: string, fn: () => Promise<void>) {
  try { await fn(); n++; console.log(`ok   ${name}`); } catch (e) { console.error(`FAIL ${name}`); throw e; }
}

type Rec = Record<string, unknown>;
const image = (size: number, seed: number, type = "image/png") =>
  new Blob([Uint8Array.from({ length: size }, (_, i) => (i * 31 + seed * 17 + (i >> 8)) & 255)], { type });
const records = (plates: number) => ({
  exported_at: "2026-12-23T10:00:00Z", experiments: [{ id: 1, uid: "u-1", name: "Ñandú 1" }], antibiograms: [{ id: 2, experiment_id: 1 }],
  plates: Array.from({ length: plates }, (_, i): Rec => ({ id: i + 1, antibiogram_id: 2, image_key: `k${i}`, annotated_key: `k${i}a` })), templates: [],
});
const keysOf = (r: ReturnType<typeof records>) => r.plates.flatMap((p) => [p.image_key, p.annotated_key] as string[]);
const same = async (a: Blob, b: Blob) => Buffer.from(await a.arrayBuffer()).equals(Buffer.from(await b.arrayBuffer()));

await test("CRC-32", async () => assert.equal(crc32(new TextEncoder().encode("123456789")), 0xcbf43926));

await test("both formats keep the records and the images", async () => {
  const r = records(3), images = new Map(keysOf(r).map((k, i) => [k, image(5000 + i, i, i % 2 ? "image/jpeg" : "image/png")]));
  for (const zip of [true, false]) {
    const file = await writeBackup(r, keysOf(r), async (k) => images.get(k), { zip });
    assert.equal(backupExtension(file), zip ? ".antibiogramj.zip" : ".antibiogramj.json");
    // As read from disk: without its type.
    const o = await openBackup<ReturnType<typeof records>>(new Blob([file]));
    assert.deepEqual(o.records.plates, r.plates);
    assert.deepEqual(o.records.experiments, r.experiments);
    assert.deepEqual(o.keys, keysOf(r));
    for (const [k, b] of images) {
      const got = await o.image(k);
      assert.equal(got.type, b.type);
      assert.ok(await same(got, b), `${zip} ${k}`);
    }
  }
});

await test("a backup made by the previous versions of the app is read", async () => {
  const img = image(300, 1);
  const old = { format: "antibiogramj-backup", version: 1, ...records(1), blobs: { k0: await toDataUrl(img), k0a: await toDataUrl(img) } };
  const o = await openBackup(new Blob([JSON.stringify(old)]));
  assert.ok(await same(await o.image("k0a"), img));
});

await test("one experiment is sent as JSON until its images are large, then as ZIP", async () => {
  const r = records(2), b = image(1000, 1);
  assert.equal((await writeBackup(r, keysOf(r), async () => b, { zip: false, maxJson: 4000 })).type, "application/json");
  assert.equal((await writeBackup(r, keysOf(r), async () => b, { zip: false, maxJson: 3999 })).type, "application/zip");
});

await test("400 plates (over the longest text of a browser) are written and read", async () => {
  const r = records(400), base = Array.from({ length: 4 }, (_, i) => image(1.2e6, i)); // repeated, to save memory in the test
  const file = await writeBackup(r, keysOf(r), async (k) => base[parseInt(k.slice(1)) % 4], { zip: true });
  assert.ok(file.size * 4 / 3 > constants.MAX_STRING_LENGTH, "as JSON it would not fit");
  const o = await openBackup<ReturnType<typeof records>>(file);
  assert.equal(o.records.plates.length, 400);
  assert.equal(o.keys.length, 800);
  assert.ok(await same(await o.image("k399a"), base[3]));
  for (const k of o.keys.filter((_, i) => i % 40 === 0)) assert.equal((await o.image(k)).size, 1.2e6);
});

await test("ZIP64 fields (files over 4 GB)", async () => {
  const entries = Array.from({ length: 5 }, (_, i) => ({ name: `f${i}`, data: image(100 + i, i) }));
  const z = await readZip(await writeZip(entries, 200));
  assert.equal(z.size, 5);
  for (const e of entries) assert.ok(await same(await z.get(e.name)!.read(), e.data));
});

await test("damaged and foreign files are refused with a clear message", async () => {
  const r = records(2), file = await writeBackup(r, keysOf(r), async (k) => image(5000, k.length), { zip: true });
  const bytes = new Uint8Array(await file.arrayBuffer());
  await assert.rejects(openBackup(new Blob([bytes.slice(0, bytes.length / 2)])), /incomplete or damaged/);
  const at = bytes.findIndex((_, i) => i > 4000);
  bytes[at] ^= 1; // one bit of an image
  const o = await openBackup(new Blob([bytes]));
  await assert.rejects(async () => { for (const k of o.keys) await o.image(k); }, /incomplete or damaged/);
  await assert.rejects(openBackup(new Blob(["hello"])), /not an AntibiogramJ backup/);
  await assert.rejects(openBackup(new Blob([JSON.stringify({ format: "other" })])), /not an AntibiogramJ backup/);
  await assert.rejects(openBackup(await writeZip([{ name: "a.txt", data: new Blob(["x"]) }])), /not an AntibiogramJ backup/);
  await assert.rejects(openBackup(new Blob([JSON.stringify({ format: "antibiogramj-backup", version: 9 })])), /newer version/);
});

await test("a ZIP compressed by another program is read", async () => {
  const text = Buffer.from("antibiogram ".repeat(50)), packed = deflateRawSync(text), name = Buffer.from("a.txt");
  const u16 = (...v: number[]) => { const b = Buffer.alloc(2 * v.length); v.forEach((x, i) => b.writeUInt16LE(x, 2 * i)); return b; };
  const u32 = (...v: number[]) => { const b = Buffer.alloc(4 * v.length); v.forEach((x, i) => b.writeUInt32LE(x, 4 * i)); return b; };
  const common = Buffer.concat([u16(0, 8, 0, 33), u32(crc32(text), packed.length, text.length), u16(name.length, 0)]);
  const local = Buffer.concat([u32(0x04034b50), u16(20), common, name, packed]);
  const central = Buffer.concat([u32(0x02014b50), u16(20, 20), common, u16(0, 0, 0), u32(0, 0), name]);
  const end = Buffer.concat([u32(0x06054b50), u16(0, 0, 1, 1), u32(central.length, local.length), u16(0)]);
  const z = await readZip(new Blob([local, central, end]));
  assert.equal(await (await z.get("a.txt")!.read()).text(), text.toString());
});

console.log(`\n${n} tests passed`);
