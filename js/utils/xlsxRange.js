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

/** zip 안의 파일 하나를 글자로 (없으면 null). 받는 양 = 그 파일의 압축 크기 + 머리 약간 */
export async function readZipText(zip, name) {
  const e = zip.entries.get(name);
  if (!e) return null;
  // 로컬 머리(30바이트 + 이름 + 추가 칸)는 목차와 길이가 다를 수 있어 넉넉히 받은 뒤 실제 길이로 자름
  const pad = 30 + e.nameLen + 1024;
  const buf = await zip.source.read(e.offset, Math.min(zip.source.size, e.offset + pad + e.compSize));
  const dv = new DataView(buf);
  if (u32(dv, 0) !== 0x04034b50) throw new Error(`엑셀 파일 안의 ${name} 위치가 올바르지 않습니다 (파일이 저장되는 중일 수 있습니다. 잠시 뒤 다시 시도해 주세요).`);
  const start = 30 + u16(dv, 26) + u16(dv, 28);
  const data = new Uint8Array(buf, start, e.compSize);
  let out;
  if (e.method === 0) out = data;
  else if (e.method === 8) out = await inflateRaw(data);
  else throw new Error(`지원하지 않는 압축 방식입니다 (${e.method}).`);
  return new TextDecoder('utf-8').decode(out);
}

const parseXml = (text) => new DOMParser().parseFromString(text, 'application/xml');
const byTag = (node, tag) => Array.from(node.getElementsByTagName(tag));

/** 시트 목록: [{ name, path, hidden }] (엑셀 탭 순서 그대로) */
export async function listSheets(zip) {
  const wb = await readZipText(zip, 'xl/workbook.xml');
  if (!wb) throw new Error('엑셀 파일 안에 시트 목록(workbook.xml)이 없습니다.');
  const relsText = await readZipText(zip, 'xl/_rels/workbook.xml.rels');
  const rels = new Map(relsText ? byTag(parseXml(relsText), 'Relationship').map((r) => [r.getAttribute('Id'), r.getAttribute('Target')]) : []);
  return byTag(parseXml(wb), 'sheet').map((s) => {
    const rid = s.getAttribute('r:id') || s.getAttributeNS('http://schemas.openxmlformats.org/officeDocument/2006/relationships', 'id');
    let target = rels.get(rid) || '';
    target = target.startsWith('/') ? target.slice(1) : `xl/${target.replace(/^\.\//, '')}`;
    return { name: s.getAttribute('name'), path: target, hidden: (s.getAttribute('state') || 'visible') !== 'visible' };
  });
}

/** 글자 모음 (모든 시트가 함께 씀). 읽은 결과는 zip 객체에 보관해 다시 받지 않음 */
async function sharedStrings(zip) {
  if (zip.strings) return zip.strings;
  const text = await readZipText(zip, 'xl/sharedStrings.xml');
  // 일본어 등의 읽는 법(rPh) 칸은 빼고 본문 글자만
  zip.strings = text ? byTag(parseXml(text), 'si').map((si) => byTag(si, 't').filter((t) => t.parentNode?.nodeName !== 'rPh').map((t) => t.textContent).join('')) : [];
  return zip.strings;
}

const colIndex = (ref) => { let n = 0; for (const ch of ref.replace(/\d+$/, '')) n = n * 26 + (ch.charCodeAt(0) - 64); return n - 1; };

/** 시트 하나 → 2차원 배열 (행·열 모두 0부터, 빈 칸은 '') */
export async function readSheetRows(zip, sheet) {
  const text = await readZipText(zip, sheet.path);
  if (text == null) throw new Error(`시트 "${sheet.name}"의 내용을 찾지 못했습니다.`);
  const strings = await sharedStrings(zip);
  const rows = [];
  byTag(parseXml(text), 'row').forEach((r) => {
    const ri = Number(r.getAttribute('r')) - 1;
    const row = rows[ri] || (rows[ri] = []);
    byTag(r, 'c').forEach((c) => {
      const ref = c.getAttribute('r'); if (!ref) return;
      const t = c.getAttribute('t');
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
  return rows;
}
