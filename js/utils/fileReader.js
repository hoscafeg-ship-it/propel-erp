// 엑셀(.xlsx/.xls)과 CSV 파일을 표(2차원 배열)로 읽고, 엑셀 파일을 만듭니다.
// - 한국어 윈도우 엑셀이 저장한 CSV는 EUC-KR(CP949)인 경우가 많아 자동으로 판별합니다.
// - .xlsx 는 SheetJS를 필요할 때만 불러옵니다 (인터넷 연결 필요).
const SHEETJS_URL = 'https://cdnjs.cloudflare.com/ajax/libs/xlsx/0.18.5/xlsx.full.min.js';
let sheetjs = null;

export function loadSheetJS() {
  if (window.XLSX) return Promise.resolve(window.XLSX);
  if (sheetjs) return sheetjs;
  const failMsg = '엑셀 파일을 읽는 도구를 불러오지 못했습니다. 인터넷 연결을 확인하거나, 엑셀에서 "CSV UTF-8"로 저장해 올려 주세요.';
  sheetjs = new Promise((resolve, reject) => {
    const s = document.createElement('script');
    const timer = setTimeout(() => { sheetjs = null; reject(new Error(failMsg)); }, 15000);
    s.src = SHEETJS_URL;
    s.onload = () => { clearTimeout(timer); if (window.XLSX) resolve(window.XLSX); else { sheetjs = null; reject(new Error(failMsg)); } };
    s.onerror = () => { clearTimeout(timer); sheetjs = null; reject(new Error(failMsg)); };
    document.head.append(s);
  });
  return sheetjs;
}

function decodeText(buffer) {
  const utf8 = new TextDecoder('utf-8').decode(buffer);
  if (!utf8.includes('\uFFFD')) return utf8.replace(/^\uFEFF/, '');
  try { return new TextDecoder('euc-kr').decode(buffer); } catch { return utf8; }
}

/** CSV/TSV 한 덩어리 → 2차원 배열 (따옴표 안의 쉼표·줄바꿈 처리) */
export function parseDelimited(text) {
  const firstLine = text.split(/\r?\n/, 1)[0] || '';
  const delim = (firstLine.match(/\t/g) || []).length > (firstLine.match(/,/g) || []).length ? '\t' : ',';
  const rows = []; let row = []; let cell = ''; let quoted = false;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"' && text[i + 1] === '"') { cell += '"'; i += 1; } else if (ch === '"') quoted = false; else cell += ch;
    } else if (ch === '"' && cell === '') quoted = true;
    else if (ch === delim) { row.push(cell); cell = ''; }
    else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && text[i + 1] === '\n') i += 1;
      row.push(cell); rows.push(row); row = []; cell = '';
    } else cell += ch;
  }
  if (cell !== '' || row.length) { row.push(cell); rows.push(row); }
  return rows.filter((r) => r.some((c) => String(c).trim() !== ''));
}

/** 셀 값 정리: ="0012" 형식(엑셀에서 글자로 지키는 표기)과 앞뒤 공백 */
export const cleanCell = (v) => String(v ?? '').replace(/^="(.*)"$/s, '$1').trim();

/** 파일 → { rows: 2차원 배열(글자), sheetName } */
export async function readTableFile(file) {
  const name = file.name.toLowerCase();
  const buffer = await file.arrayBuffer();
  if (name.endsWith('.xlsx') || name.endsWith('.xls')) {
    const XLSX = await loadSheetJS();
    let wb;
    try { wb = XLSX.read(buffer, { type: 'array' }); } catch (e) {
      throw new Error(`엑셀 파일을 열 수 없습니다. 암호가 걸린 파일이면 암호를 풀고 다시 저장해 주세요. (${e.message})`);
    }
    // raw:false → 화면에 보이는 글자 그대로 (긴 숫자가 지수로 바뀌지 않게 셀 형식이 '텍스트'면 그대로 옴)
    const sheets = wb.SheetNames.map((name) => ({
      name,
      rows: XLSX.utils.sheet_to_json(wb.Sheets[name], { header: 1, raw: false, defval: '' })
        .map((r) => r.map(cleanCell)).filter((r) => r.some((c) => c !== '')),
    }));
    // 카페24 주문 파일처럼 시트가 여러 개면 내용이 가장 많은 시트가 그날 출고분
    const main = sheets.reduce((a, b) => (b.rows.length > a.rows.length ? b : a), sheets[0]);
    return { rows: main.rows, sheetName: main.name, sheets };
  }
  const rows = parseDelimited(decodeText(buffer)).map((r) => r.map(cleanCell));
  return { rows, sheetName: file.name, sheets: [{ name: file.name, rows }] };
}

/** 머리글 행 찾기: 아는 단어가 가장 많이 들어 있는 행 (앞쪽 10행 중) */
export function findHeaderRow(rows, keywords) {
  let best = 0; let bestScore = -1;
  rows.slice(0, 10).forEach((r, i) => {
    const score = r.filter((c) => keywords.some((k) => String(c).replace(/\s/g, '').includes(k))).length;
    if (score > bestScore) { best = i; bestScore = score; }
  });
  return best;
}

/** 엑셀 파일 만들기. textCols 에 든 열은 '텍스트' 형식으로 (바코드 앞자리 0, 긴 숫자 보호) */
export async function downloadXlsx(filename, header, rows, { textCols = [], sheetName = 'Sheet1', widths = [] } = {}) {
  const XLSX = await loadSheetJS();
  const ws = XLSX.utils.aoa_to_sheet([header, ...rows]);
  const range = XLSX.utils.decode_range(ws['!ref']);
  for (let r = 1; r <= range.e.r; r += 1) {
    textCols.forEach((c) => {
      const addr = XLSX.utils.encode_cell({ r, c });
      if (ws[addr]) { ws[addr].t = 's'; ws[addr].v = String(ws[addr].v ?? ''); ws[addr].z = '@'; }
    });
  }
  ws['!cols'] = header.map((_, i) => ({ wch: widths[i] || 14 }));
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, sheetName);
  XLSX.writeFile(wb, filename);
}

/** 여러 시트 엑셀 만들기: sheets = [{ name, header, rows }] (모든 칸을 보이는 글자 그대로) */
export async function downloadWorkbook(filename, sheets) {
  const XLSX = await loadSheetJS();
  const wb = XLSX.utils.book_new();
  sheets.forEach((sh) => {
    const ws = XLSX.utils.aoa_to_sheet([sh.header, ...sh.rows]);
    ws['!cols'] = sh.header.map((h) => ({ wch: Math.max(8, Math.min(30, String(h).length * 2 + 4)) }));
    XLSX.utils.book_append_sheet(wb, ws, String(sh.name).slice(0, 31) || 'Sheet');
  });
  XLSX.writeFile(wb, filename);
}
