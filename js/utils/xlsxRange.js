// 큰 엑셀(.xlsx) 파일에서 필요한 부분만 읽기.
// .xlsx 는 zip 파일이고 사진(xl/media)·표(xl/worksheets)·글자 모음(xl/sharedStrings.xml)이 따로 들어 있습니다.
// 파일 끝의 목차만 먼저 읽고, 시트 목록과 보려는 시트만 골라 받으므로 사진이 많은 100MB 파일도
// 실제로 받는 양은 수백 KB 정도입니다. 사진은 받지 않습니다.
//
// source = { size, read(start, end) → Promise<ArrayBuffer> }  (end 는 포함하지 않음)
//   - 내 PC 파일: blobSource(file)
//   - 구글 드라이브: 통신 계층(api.js)의 범위 다운로드를 감싼 것 (unloadingService 에서 만듦)

export const blobSource = (blob) => ({ size: blob.size, read: (s, e) => blob.slice(s, e).arrayBuffer() });

const u16 = (dv, o) => dv.getUint16(o, true);
const u32 = (dv, o) => dv.getUint32(o, true);

/** zip 목차 읽기 → { entries: Map(이름 → { method, compSize, size, offset, nameLen }), source } */
export async function openZip(source) {
  if (!source.size || source.size < 22) throw new Error('엑셀 파일이 비어 있거나 손상되었습니다.');
  const tailLen = Math.min(source.size, 22 + 65535);
  const tailStart = source.size - tailLen;
  const tail = new DataView(await source.read(tailStart, source.size));
  let eocd = -1;
  for (let i = tail.byteLength - 22; i >= 0; i -= 1) { if (u32(tail, i) === 0x06054b50) { eocd = i; break; } }
  if (eocd < 0) throw new Error('엑셀(.xlsx) 파일 형식이 아닙니다. 예전 .xls 파일이면 엑셀에서 .xlsx 로 다시 저장해 주세요.');
  const count = u16(tail, eocd + 10);
  const cdSize = u32(tail, eocd + 12);
  const cdOffset = u32(tail, eocd + 16);
  if (cdOffset === 0xffffffff || count === 0xffff) throw new Error('파일이 너무 커서(4GB 이상 형식) 읽을 수 없습니다.');
  // 목차가 이미 받은 끝부분 안에 있으면 다시 받지 않음
  const cd = cdOffset >= tailStart
    ? new DataView(tail.buffer, cdOffset - tailStart, cdSize)
    : new DataView(await source.read(cdOffset, cdOffset + cdSize));
  const entries = new Map();
  const dec = new TextDecoder('utf-8');
  let p = 0;
  for (let k = 0; k < count && p + 46 <= cd.byteLength; k += 1) {
    if (u32(cd, p) !== 0x02014b50) break;
    const nameLen = u16(cd, p + 28); const extraLen = u16(cd, p + 30); const commentLen = u16(cd, p + 32);
    const name = dec.decode(new Uint8Array(cd.buffer, cd.byteOffset + p + 46, nameLen));
    entries.set(name, { method: u16(cd, p + 10), compSize: u32(cd, p + 20), size: u32(cd, p + 24), offset: u32(cd, p + 42), nameLen });
    p += 46 + nameLen + extraLen + commentLen;
  }
  return { entries, source };
}

async function inflateRaw(bytes) {
  if (typeof DecompressionStream === 'undefined') throw new Error('이 브라우저는 압축 풀기를 지원하지 않습니다. 최신 크롬이나 엣지에서 열어 주세요.');
  const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

// 로컬 머리(30바이트 + 이름 + 추가 칸)는 목차와 길이가 다를 수 있어 넉넉히 받은 뒤 실제 길이로 자름
const PAD = 30 + 1024;

/** 받은 조각(buf, 파일 안 시작 위치 base)에서 파일 하나를 꺼내 글자로 */
async function extract(buf, base, e, name) {
  const dv = new DataView(buf, e.offset - base);
  if (dv.byteLength < 30 || u32(dv, 0) !== 0x04034b50) throw new Error(`엑셀 파일 안의 ${name} 위치가 올바르지 않습니다 (파일이 저장되는 중일 수 있습니다. 잠시 뒤 다시 시도해 주세요).`);
  const start = e.offset - base + 30 + u16(dv, 26) + u16(dv, 28);
  const data = new Uint8Array(buf, start, e.compSize);
  let out;
  if (e.method === 0) out = data;
  else if (e.method === 8) out = await inflateRaw(data);
  else throw new Error(`지원하지 않는 압축 방식입니다 (${e.method}).`);
  return new TextDecoder('utf-8').decode(out);
}

/**
 * zip 안의 여러 파일을 글자로 → Map(이름 → 글자, 없는 파일은 빠짐).
 * 파일 안에서 가까이 붙어 있는 것끼리는 한 번에 받음 (엑셀은 시트들을 앞쪽에 모아 저장하고 사진은 뒤에 두므로
 * 시트 수백 개도 보통 요청 한두 번). 사이에 사진이 끼어 있으면(maxGap 초과) 따로 받아 사진은 받지 않음.
 */
export async function readZipTexts(zip, names, { maxGap = 256 * 1024, maxSpan = 8 * 1024 * 1024 } = {}) {
  const list = [...new Set(names)].map((n) => ({ n, e: zip.entries.get(n) })).filter((x) => x.e).sort((a, b) => a.e.offset - b.e.offset);
  const groups = [];
  list.forEach((x) => {
    const end = x.e.offset + x.e.nameLen + PAD + x.e.compSize;
    const g = groups[groups.length - 1];
    if (g && x.e.offset - g.end <= maxGap && end - g.start <= maxSpan) { g.items.push(x); g.end = Math.max(g.end, end); }
    else groups.push({ start: x.e.offset, end, items: [x] });
  });
  const out = new Map();
  for (const g of groups) {
    const buf = await zip.source.read(g.start, Math.min(zip.source.size, g.end));
    for (const x of g.items) out.set(x.n, await extract(buf, g.start, x.e, x.n));
  }
  return out;
}

/** zip 안의 파일 하나를 글자로 (없으면 null) */
export async function readZipText(zip, name) {
  return (await readZipTexts(zip, [name])).get(name) ?? null;
}

const parseXml = (text) => new DOMParser().parseFromString(text, 'application/xml');
const byTag = (node, tag) => Array.from(node.getElementsByTagName(tag));

/** 시트 목록: [{ name, path, hidden }] (엑셀 탭 순서 그대로) */
export async function listSheets(zip) {
  const got = await readZipTexts(zip, ['xl/workbook.xml', 'xl/_rels/workbook.xml.rels']);
  const wb = got.get('xl/workbook.xml');
  if (!wb) throw new Error('엑셀 파일 안에 시트 목록(workbook.xml)이 없습니다.');
  const relsText = got.get('xl/_rels/workbook.xml.rels');
  const rels = new Map(relsText ? byTag(parseXml(relsText), 'Relationship').map((r) => [r.getAttribute('Id'), r.getAttribute('Target')]) : []);
  return byTag(parseXml(wb), 'sheet').map((s) => {
    const rid = s.getAttribute('r:id') || s.getAttributeNS('http://schemas.openxmlformats.org/officeDocument/2006/relationships', 'id');
    let target = rels.get(rid) || '';
    target = target.startsWith('/') ? target.slice(1) : `xl/${target.replace(/^\.\//, '')}`;
    return { name: s.getAttribute('name'), path: target, hidden: (s.getAttribute('state') || 'visible') !== 'visible' };
  });
}

/** 글자 모음 (모든 시트가 함께 씀). 읽은 결과는 zip 객체에 보관해 다시 받지 않음 */
function parseStrings(zip, text) {
  // 일본어 등의 읽는 법(rPh) 칸은 빼고 본문 글자만
  zip.strings = text ? byTag(parseXml(text), 'si').map((si) => byTag(si, 't').filter((t) => t.parentNode?.nodeName !== 'rPh').map((t) => t.textContent).join('')) : [];
  return zip.strings;
}

const colIndex = (ref) => { let n = 0; for (const ch of ref.replace(/\d+$/, '')) n = n * 26 + (ch.charCodeAt(0) - 64); return n - 1; };

/** 'B3' → { r: 2, c: 1 } (0부터) */
const cellPos = (ref) => ({ r: Number(ref.replace(/^[A-Z]+/, '')) - 1, c: colIndex(ref) });

/** 시트 XML → { rows: 2차원 배열(행·열 0부터, 빈 칸 ''), merges: [{ r1, c1, r2, c2 }] (합친 칸) } */
function parseSheet(text, strings) {
  const doc = parseXml(text);
  const rows = [];
  byTag(doc, 'row').forEach((r) => {
    const ri = Number(r.getAttribute('r')) - 1;
    const row = rows[ri] || (rows[ri] = []);
    byTag(r, 'c').forEach((c) => {
      const ref = c.getAttribute('r'); if (!ref) return;
      const t = c.getAttribute('t');
      // 수식 칸은 엑셀이 저장해 둔 계산 결과(<v>)를 씀
      const v = c.getElementsByTagName('v')[0]?.textContent ?? '';
      let val;
      if (t === 's') val = strings[Number(v)] ?? '';
      else if (t === 'inlineStr') val = byTag(c, 't').map((x) => x.textContent).join('');
      else if (t === 'b') val = v === '1' ? 'TRUE' : 'FALSE';
      else val = v;
      row[colIndex(ref)] = String(val).trim();
    });
  });
  for (let i = 0; i < rows.length; i += 1) { rows[i] = Array.from(rows[i] || [], (x) => x ?? ''); }
  const merges = byTag(doc, 'mergeCell').map((m) => {
    const [a, b = a] = String(m.getAttribute('ref') || '').split(':');
    const p = cellPos(a); const q = cellPos(b);
    return { r1: p.r, c1: p.c, r2: q.r, c2: q.c };
  }).filter((m) => m.r1 >= 0 && m.c1 >= 0);
  return { rows, merges };
}

/** 여러 시트를 한꺼번에 → Map(시트 이름 → { rows, merges }). 글자 모음도 같은 요청으로 받음 */
export async function readSheets(zip, sheets) {
  const want = sheets.map((s) => s.path);
  if (!zip.strings) want.push('xl/sharedStrings.xml');
  const got = await readZipTexts(zip, want);
  if (!zip.strings) parseStrings(zip, got.get('xl/sharedStrings.xml'));
  const out = new Map();
  sheets.forEach((s) => {
    const text = got.get(s.path);
    if (text == null) throw new Error(`시트 "${s.name}"의 내용을 찾지 못했습니다.`);
    out.set(s.name, parseSheet(text, zip.strings));
  });
  return out;
}

/** 시트 하나 → 2차원 배열 (예전 호출용) */
export async function readSheetRows(zip, sheet) {
  return (await readSheets(zip, [sheet])).get(sheet.name).rows;
}
