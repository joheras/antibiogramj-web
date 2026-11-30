// Minimal .xlsx reader (no dependencies), the counterpart of xlsx.ts: the cell values of one worksheet.
// ZIP entries are stored or deflated (DecompressionStream, available in browsers and Node 18+); the XML is
// read with regular expressions so that it also runs outside the browser (scripts/test-custom-antibiotics.mts).

export type Value = string | number | null;

const u16 = (b: Uint8Array, i: number) => b[i] | (b[i + 1] << 8);
const u32 = (b: Uint8Array, i: number) => (u16(b, i) | (u16(b, i + 2) << 16)) >>> 0;

async function inflate(data: Uint8Array): Promise<Uint8Array> {
  const stream = new Blob([data]).stream().pipeThrough(new DecompressionStream("deflate-raw"));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

/** The files of a ZIP archive, by name. */
async function unzip(buffer: ArrayBuffer): Promise<Map<string, string>> {
  const b = new Uint8Array(buffer);
  let end = -1;
  for (let i = b.length - 22; i >= Math.max(0, b.length - 22 - 65535); i--) {
    if (u32(b, i) === 0x06054b50) { end = i; break; }
  }
  if (end < 0) throw new Error("The file is not an Excel workbook (.xlsx)");
  const files = new Map<string, string>();
  const decoder = new TextDecoder();
  for (let n = u16(b, end + 10), p = u32(b, end + 16); n > 0; n--) {
    if (u32(b, p) !== 0x02014b50) throw new Error("Damaged Excel file");
    const method = u16(b, p + 10), size = u32(b, p + 20), nameLen = u16(b, p + 28);
    const local = u32(b, p + 42);
    const name = decoder.decode(b.subarray(p + 46, p + 46 + nameLen));
    p += 46 + nameLen + u16(b, p + 30) + u16(b, p + 32);
    if (!/\.(xml|rels)$/.test(name)) continue;
    const start = local + 30 + u16(b, local + 26) + u16(b, local + 28);
    const raw = b.subarray(start, start + size);
    if (method !== 0 && method !== 8) throw new Error("Unsupported compression in the Excel file");
    files.set(name, decoder.decode(method === 0 ? raw : await inflate(raw)));
  }
  return files;
}

const unescape = (s: string) => s.replace(/&(lt|gt|amp|quot|apos|#\d+|#x[0-9a-f]+);/gi, (_, e: string) =>
  ({ lt: "<", gt: ">", amp: "&", quot: '"', apos: "'" } as Record<string, string>)[e.toLowerCase()]
  ?? String.fromCodePoint(e[1].toLowerCase() === "x" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10)));

/** The text of all the <t> elements inside ``xml`` (rich text runs are joined). */
const texts = (xml: string) => [...xml.matchAll(/<(?:\w+:)?t(?:\s[^>]*)?>([\s\S]*?)<\/(?:\w+:)?t>/g)].map((m) => unescape(m[1])).join("");

function column(ref: string): number {
  let c = 0;
  for (const ch of ref.replace(/\d+$/, "")) c = c * 26 + ch.toUpperCase().charCodeAt(0) - 64;
  return c - 1;
}

/** Rows of the worksheet called ``sheetName`` (the first one when it does not exist). */
export async function readSheet(buffer: ArrayBuffer, sheetName?: string): Promise<Value[][]> {
  const files = await unzip(buffer);
  const workbook = files.get("xl/workbook.xml");
  if (!workbook) throw new Error("The file is not an Excel workbook (.xlsx)");
  const sheets = [...workbook.matchAll(/<(?:\w+:)?sheet\s[^>]*>/g)].map((m) => ({
    name: unescape(/\sname="([^"]*)"/.exec(m[0])?.[1] ?? ""), rid: /\sr:id="([^"]*)"/.exec(m[0])?.[1] ?? "",
  }));
  const sheet = sheets.find((s) => s.name.toLowerCase() === sheetName?.toLowerCase()) ?? sheets[0];
  const rels = files.get("xl/_rels/workbook.xml.rels") ?? "";
  const rel = [...rels.matchAll(/<(?:\w+:)?Relationship\s[^>]*>/g)].map((m) => m[0]).find((r) => r.includes(`Id="${sheet?.rid}"`));
  const target = rel && /Target="([^"]*)"/.exec(rel)?.[1];
  const path = target ? (target.startsWith("/") ? target.slice(1) : `xl/${target}`) : "xl/worksheets/sheet1.xml";
  const xml = files.get(path);
  if (!xml) throw new Error("The workbook has no worksheet");
  const shared = [...(files.get("xl/sharedStrings.xml") ?? "").matchAll(/<(?:\w+:)?si>([\s\S]*?)<\/(?:\w+:)?si>/g)].map((m) => texts(m[1]));

  const rows: Value[][] = [];
  for (const row of xml.matchAll(/<(?:\w+:)?row\b([^>]*?)(?:\/>|>([\s\S]*?)<\/(?:\w+:)?row>)/g)) {
    const r = Number(/\sr="(\d+)"/.exec(row[1])?.[1] ?? rows.length + 1) - 1;
    const values: Value[] = [];
    for (const cell of (row[2] ?? "").matchAll(/<(?:\w+:)?c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/(?:\w+:)?c>)/g)) {
      const attrs = cell[1], body = cell[2] ?? "";
      const ref = /\sr="([A-Z]+\d*)"/i.exec(attrs)?.[1];
      const type = /\st="([^"]*)"/.exec(attrs)?.[1] ?? "n";
      const v = /<(?:\w+:)?v>([\s\S]*?)<\/(?:\w+:)?v>/.exec(body)?.[1];
      let value: Value = null;
      if (type === "s") value = v !== undefined ? shared[Number(v)] ?? null : null;
      else if (type === "inlineStr") value = texts(body);
      else if (type === "str" || type === "e") value = v !== undefined ? unescape(v) : null;
      else if (type === "b") value = v === "1" ? "TRUE" : "FALSE";
      else if (v !== undefined && v !== "") value = Number(v);
      values[ref ? column(ref) : values.length] = value;
    }
    rows[r] = Array.from(values, (x) => x ?? null);
  }
  return Array.from(rows, (x) => x ?? []);
}
