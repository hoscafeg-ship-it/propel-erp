// 하역일정: 구글 드라이브(또는 내 PC)의 하역일정 엑셀에서 시트(일정)마다 표를 읽어 보여 줍니다.
// 파일은 사진 때문에 크므로 utils/xlsxRange.js 로 시트 목록과 보려는 시트만 받습니다.
// 시트 구조 (회사 양식): 1~3행 "2026. 12. 01 (화) 석적창고 오전 10시" / "1x 20F' + 합차 (3 팔레트)" / "하역참여인원 : …",
// 머리글 "제품명 | 모델번호 | 제품수량 | 카톤박스/팔레트 | 비고", 그 아래 구간 줄("1 X 20F'")·품목 줄·소계 줄.
// 재고는 바꾸지 않습니다. "입고 초안"은 입고 화면에 품목을 넘길 뿐이고, 직원이 입고 처리를 눌러야 반영됩니다.
import { state } from '../core/state.js';
import { driveApi, ApiError } from './api.js';
import { getSetting, setSetting } from './dbService.js';
import { ledgerBetween, postInOut, cancelTxn } from './transactionService.js';
import { dateString } from '../utils/formatter.js';
import { resolve, rememberChoices, refreshCatalog } from './dictionaryService.js';
import { quickCreateProducts } from './productService.js';
import { inferProduct } from '../utils/productInference.js';
import { openZip, listSheets, readSheets, blobSource } from '../utils/xlsxRange.js';

export const FILE_KEY = '하역일정파일';
export const API_KEY_KEY = 'Google API 키 (파일 선택용)';
export const WATCH_MS = 2 * 60 * 1000; // 수정 여부 확인 주기 (수정 시각만 가볍게 확인)
const SEEN_KEY = 'propel.unloading.seen'; // 브라우저마다 "마지막으로 본 내용" (새 시트·바뀐 줄 표시용)
const XLSX_MIME = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

export function linkedFile() {
  const [id = '', name = ''] = String(getSetting(FILE_KEY) || '').split('|');
  return id ? { id, name } : null;
}
export const pickerApiKey = () => String(getSetting(API_KEY_KEY) || '').trim();
export async function saveLinkedFile(file) { await setSetting(FILE_KEY, file ? `${file.id}|${file.name}` : ''); }
export async function savePickerApiKey(key) { await setSetting(API_KEY_KEY, String(key || '').trim()); }

// ---------- 파일 열기 (같은 파일·같은 수정 시각이면 다시 받지 않음) ----------
let book = null; // { key, source: 'drive'|'local', info, zip, sheets, rows: Map }

export async function fileInfo() {
  const f = linkedFile();
  if (!f) throw new ApiError('validation', '아직 하역일정 파일을 연결하지 않았습니다.');
  try {
    return await driveApi.fileInfo(f.id);
  } catch (e) {
    if (e.status === 404 || e.status === 403) {
      const err = new ApiError('pick', '이 계정에서는 아직 하역일정 파일을 열 수 없습니다. "드라이브에서 파일 고르기"로 같은 파일을 한 번 골라 주세요 (보안상 계정마다 한 번 필요합니다).', e.status);
      throw err;
    }
    throw e;
  }
}

/** 드라이브 파일 열기: 수정 시각이 같으면 기억한 것을 그대로 씀 */
export async function openDriveBook({ force = false } = {}) {
  const info = await fileInfo();
  if (info.mimeType === 'application/vnd.google-apps.spreadsheet') throw new ApiError('validation', '구글 시트 형식 파일입니다. 이 화면은 엑셀(.xlsx) 파일을 읽습니다.');
  if (info.mimeType && info.mimeType !== XLSX_MIME && !/\.xlsx$/i.test(info.name)) throw new ApiError('validation', `엑셀(.xlsx) 파일이 아닙니다: ${info.name}`);
  const key = `drive:${info.id}:${info.modifiedTime}`;
  if (!force && book?.key === key) return book;
  const size = Number(info.size || 0);
  const zip = await openZip({ size, read: (s, e) => driveApi.readRange(info.id, s, e) });
  book = { key, source: 'drive', info, zip, sheets: await listSheets(zip), rows: new Map() };
  return book;
}

/** 내 PC 파일 열기 (연결 없이 바로 보기, 데모 모드). 자동 갱신은 되지 않음 */
export async function openLocalBook(file) {
  const zip = await openZip(blobSource(file));
  book = { key: `local:${file.name}:${file.size}:${file.lastModified}`, source: 'local', info: { name: file.name, size: file.size, modifiedTime: new Date(file.lastModified).toISOString() }, zip, sheets: await listSheets(zip), rows: new Map() };
  return book;
}
export const currentBook = () => book;

/**
 * 모든 시트를 일정으로 (숨긴 시트 제외). 시트 표는 파일 앞쪽에 모여 있어 보통 요청 한두 번으로 읽힘.
 * 파일이 바뀌기 전까지 기억. 날짜는 시트 맨 위 제목의 날짜(시트 이름 날짜와 다를 수 있음)
 */
export async function readAllSchedules() {
  if (!book) throw new ApiError('validation', '파일을 먼저 열어 주세요.');
  if (book.schedules) return book.schedules;
  const sheets = book.sheets.filter((x) => !x.hidden);
  book.sheetData = await readSheets(book.zip, sheets);
  try { await refreshCatalog(); } catch { /* 못 읽으면 이 컴퓨터의 사전으로 */ }
  return reparseSchedules();
}

/** 제품·사전이 바뀐 뒤 이미 받은 시트로 다시 해석 (파일을 다시 받지 않음) */
export function reparseSchedules() {
  if (!book?.sheetData) return [];
  const sheets = book.sheets.filter((x) => !x.hidden);
  book.schedules = sheets.map((x, i) => { const d = book.sheetData.get(x.name); return { ...parseSchedule(d.rows, x.name, d.merges), order: i }; });
  return book.schedules;
}

/** 등록 창 기본값: 모델코드·제품명·브랜드·분류 추정 (구분 줄 이름에 브랜드가 들어 있는 경우가 많음: "프로펠 블로워") */
export function registerDefaults(item) {
  const code = item.product?.groupId || String(item.model || '').trim();
  const name0 = String(item.name || '').trim();
  const name = !name0 ? code : (compactCode(name0).includes(compactCode(code)) ? name0 : `${name0} ${code}`);
  const inf = inferProduct(code, [item.section, name0, item.model].filter(Boolean));
  const part = /부품|소모품|호스|핸들|바퀴|커버|배터리/.test(`${name0} ${item.model}`);
  let { brandCode } = inf;
  // 브랜드를 못 찾으면 같은 영문 접두어 모델(예 PPF2000 → PPF…)이 가장 많이 쓰는 브랜드
  const fam = (String(code).normalize('NFKC').toUpperCase().match(/^[A-Z]{2,}/) || [''])[0];
  if (brandCode === 'BR99' && fam) {
    const votes = {};
    state.products.filter((p) => p.brandCode && p.brandCode !== 'BR99' && String(p.groupId).toUpperCase().startsWith(fam)).forEach((p) => { votes[p.brandCode] = (votes[p.brandCode] || 0) + 1; });
    const best = Object.entries(votes).sort((a, b) => b[1] - a[1])[0];
    if (best) brandCode = best[0];
  }
  return { modelCode: code, name: name.slice(0, 100), brandCode, categoryCode: part ? 'CT98' : inf.categoryCode };
}
const compactCode = (v) => String(v || '').toUpperCase().replace(/[-_\s]/g, '');

/**
 * 하역일정에서 못 찾은 줄을 제품으로 등록하고(없는 모델만) 모델번호 칸 글자를 사전에 기억.
 * rows = [{ rawModel, modelCode, create: { name, brandCode, categoryCode } | null }]
 * 반환 { created, errors, mapped } — 다음부터 같은 모델번호는 "사전 일치"로 바로 찾음
 */
export async function registerFromSchedule(rows) {
  const want = rows.filter((r) => r.rawModel && r.modelCode);
  const exists = (code) => state.products.find((p) => p.groupId === code && p.active !== 'N');
  const seen = new Set();
  const toCreate = want.filter((r) => r.create && !exists(r.modelCode) && !seen.has(r.modelCode) && seen.add(r.modelCode))
    .map((r) => ({ groupId: r.modelCode, name: r.create.name, brandCode: r.create.brandCode, categoryCode: r.create.categoryCode, kind: r.create.categoryCode === 'CT98' ? '악세사리' : '본제품' }));
  const { created, errors } = toCreate.length ? await quickCreateProducts(toCreate, { note: '하역일정에서 등록' }) : { created: [], errors: [] };
  const failed = new Set(errors.map((e) => e.groupId));
  // 모델번호 칸 글자가 모델코드와 똑같으면 사전 없이도 찾으므로 기억하지 않음
  const pairs = want.filter((r) => !failed.has(r.modelCode) && exists(r.modelCode) && compactCode(r.rawModel) !== compactCode(r.modelCode))
    .map((r) => ({ rawName: r.rawModel, modelCode: r.modelCode }));
  const mapped = pairs.length ? await rememberChoices(pairs, '하역일정') : 0;
  reparseSchedules();
  return { created, errors, mapped };
}

export async function readSchedule(sheetName) {
  const sc = (await readAllSchedules()).find((x) => x.sheet === sheetName);
  if (!sc) throw new ApiError('validation', `시트 "${sheetName}"이(가) 없습니다.`);
  return sc;
}

/** 수정 시각만 확인: 바뀌었으면 true (드라이브 연결일 때만) */
export async function hasChanged() {
  if (!book || book.source !== 'drive') return false;
  const info = await fileInfo();
  return info.modifiedTime !== book.info.modifiedTime;
}

// ---------- 시트 해석 ----------
const clean = (v) => String(v ?? '').replace(/\s+/g, ' ').trim();

/** 시트 이름 앞 6자리(YYMMDD) → YYYY-MM-DD */
export function sheetDate(name) {
  const m = String(name).match(/^(\d{2})(\d{2})(\d{2})/);
  if (!m) return '';
  const [, y, mo, d] = m;
  return Number(mo) >= 1 && Number(mo) <= 12 && Number(d) >= 1 && Number(d) <= 31 ? `20${y}-${mo}-${d}` : '';
}

function findWarehouse(text) {
  const t = String(text).replace(/\s/g, '');
  // 긴 이름 먼저 ("남도2창고"가 "남도"로 잡히지 않게)
  return [...state.warehouses].filter((w) => w.name && t.includes(w.name)).sort((a, b) => b.name.length - a.name.length)[0] || null;
}

// 모델번호 칸을 그대로 찾았을 때만 "확정", 그 밖(앞부분 일치·추정)은 직원 확인
const EXACT = ['모델코드', '바코드', '제품ID', '사전 일치'];
const DATE_RE = /(20\d{2})\s*[.\-/년]\s*(\d{1,2})\s*[.\-/월]\s*(\d{1,2})\s*일?/;
const TIME_RE = /(오전|오후)\s*\d{1,2}\s*시(\s*\d{1,2}\s*분)?|\b\d{1,2}:\d{2}\b/;

/**
 * 시트(rows, merges) → 일정
 * { sheet, date, title, place, warehouse, time, container, people[], sections[{ name, items }], items[], skipped, warnings[] }
 * 회사 양식: 맨 위 묶음(제목 날짜·장소·시각 / 차량·컨테이너 / 하역참여인원) → 빈 줄 → (구분 줄) → 머리글
 * (제품명·모델번호·제품수량·카톤박스/팔레트·비고) → 품목 줄. 가로로 합친 줄은 구분 줄("1 X 20F'", "레인트 에어리스"),
 * 세로로 합친 제품명·비고는 아래 줄에도 같은 값, 모델·수량 없이 제품명만 있는 줄은 양식에 남은 빈 줄로 보고 건너뜀
 */
export function parseSchedule(rows, sheetName = '', merges = []) {
  const raw = (r, c) => clean(rows[r]?.[c]);
  const rowText = (r) => (rows[r] || []).map(clean).filter(Boolean);
  const mergeAt = (r, c) => merges.find((m) => r >= m.r1 && r <= m.r2 && c >= m.c1 && c <= m.c2);
  const wideRow = (r) => { const m = merges.find((x) => x.r1 === r && x.c2 - x.c1 >= 2); return !!m; };
  // 세로로 합친 칸: 합친 범위 맨 위 칸의 값
  const filled = (r, c) => { if (c == null) return ''; const v = raw(r, c); if (v) return v; const m = mergeAt(r, c); return m && m.r1 < r ? raw(m.r1, m.c1) : ''; };
  const out = { sheet: sheetName, date: sheetDate(sheetName), title: '', place: '', warehouse: null, time: '', container: '', people: [], sections: [], items: [], skipped: 0, warnings: [] };

  let head = -1; const col = {};
  for (let r = 0; r < Math.min(rows.length, 20); r += 1) {
    const cs = (rows[r] || []).map(clean);
    if (cs.some((c) => c.includes('모델')) && cs.some((c) => c.includes('수량'))) {
      head = r;
      cs.forEach((c, i) => {
        const k = c.replace(/\s/g, '');
        if (col.name == null && k.includes('제품명')) col.name = i;
        else if (col.model == null && k.includes('모델')) col.model = i;
        else if (col.qty == null && k.includes('수량')) col.qty = i;
        else if (col.cartons == null && (k.includes('카톤') || k.includes('팔레트') || k.includes('파레트') || k.includes('박스'))) col.cartons = i;
        else if (col.note == null && k.includes('비고')) col.note = i;
      });
      break;
    }
  }

  // 맨 위 묶음: 첫 빈 줄 전까지. 그 뒤 머리글 전까지의 글은 첫 구분 이름
  let section = { name: '', items: [] };
  const top = head < 0 ? Math.min(rows.length, 6) : head;
  let inTop = true; const extra = [];
  for (let r = 0; r < top; r += 1) {
    const t = rowText(r).join(' ');
    if (!t) { if (out.title) inTop = false; continue; }
    if (inTop) {
      const dm = !out.title && t.match(DATE_RE);
      if (dm) {
        out.title = t;
        out.date = `${dm[1]}-${dm[2].padStart(2, '0')}-${dm[3].padStart(2, '0')}`;
        out.warehouse = findWarehouse(t);
        out.place = t.replace(DATE_RE, '').replace(/^\s*\([^)]*\)/, '').replace(TIME_RE, '').replace(/\s+/g, ' ').trim();
      } else if (/참여|인원/.test(t)) {
        out.people = t.replace(/^.*?[:：]/, '').split(/[,，、/+]/).map(clean).filter(Boolean);
      } else out.container = out.container ? `${out.container} · ${t}` : t;
    } else extra.push(t);
  }
  const tm = `${out.title} ${out.container}`.match(TIME_RE);
  out.time = tm ? tm[0].replace(/\s+/g, ' ') : '';
  if (extra.length) section.name = extra[extra.length - 1];
  if (!out.title) out.warnings.push('맨 위에서 날짜(예: 2026. 12. 01)를 찾지 못해 시트 이름의 날짜를 썼습니다.');
  if (head < 0) { out.warnings.push('표 머리글(제품명·모델번호·제품수량)을 찾지 못해 품목을 읽지 못했습니다.'); return out; }

  const pushSection = () => { if (section.items.length) out.sections.push(section); };
  for (let r = head + 1; r < rows.length; r += 1) {
    const any = rowText(r);
    if (!any.length) continue;
    const model = raw(r, col.model); const qtyRaw = raw(r, col.qty).replace(/,/g, '');
    if (wideRow(r) && !model && !qtyRaw) { pushSection(); section = { name: any.join(' '), items: [] }; continue; } // 구분 줄
    if (!model && !qtyRaw) { if (raw(r, col.name)) out.skipped += 1; continue; } // 양식에 남은 빈 줄 (제품명만)
    if (!model && !raw(r, col.name) && !filled(r, col.name)) continue; // 합계 줄
    const name = filled(r, col.name);
    const qty = /^\d+(\.\d+)?$/.test(qtyRaw) ? Number(qtyRaw) : null;
    const m = model ? resolve(model) : { product: null, method: '미매칭' };
    const exact = !!m.product && EXACT.includes(m.method);
    const item = {
      row: r + 1, section: section.name, name, model, qty, qtyRaw,
      cartons: col.cartons != null ? raw(r, col.cartons) : '', note: col.note != null ? filled(r, col.note) : '',
      product: m.product || null, exact, method: m.product ? m.method : (m.candidates ? '후보 여러 개' : '미매칭'), candidates: m.candidates || null,
    };
    if (qty == null) out.warnings.push(`${r + 1}행 ${model || name}: 수량 ${qtyRaw ? `"${qtyRaw}"이(가) 숫자가 아닙니다` : '칸이 비어 있습니다'}.`);
    section.items.push(item); out.items.push(item);
  }
  pushSection();
  return out;
}

// ---------- 바뀐 것 표시 (이 브라우저 기준) ----------
const loadSeen = () => { try { return JSON.parse(localStorage.getItem(SEEN_KEY) || '{}'); } catch { return {}; } };
const saveSeen = (v) => { try { localStorage.setItem(SEEN_KEY, JSON.stringify(v)); } catch (e) { console.warn('하역일정 확인 기록을 저장하지 못함 (표시만 영향)', e); } };
const itemKey = (i) => `${i.section}|${i.model || i.name}`;
const itemSig = (i) => `${i.qty ?? i.qtyRaw}|${i.cartons}|${i.note}|${i.name}`;

/** 처음 보는 시트 이름 (이 파일을 처음 열면 빈 목록: 모두 새것으로 표시하지 않음) */
export function newSheetNames(fileId, sheets) {
  const seen = loadSeen()[fileId];
  if (!seen?.sheets) return [];
  return sheets.map((s) => s.name).filter((n) => !seen.sheets.includes(n));
}
export function markSheetsSeen(fileId, sheets) {
  const all = loadSeen(); all[fileId] = { ...(all[fileId] || {}), sheets: sheets.map((s) => s.name) }; saveSeen(all);
}

/** 지난번 본 내용과 비교: 줄마다 change = 'new'|'changed'|'' , removed = 빠진 줄 목록. 비교 뒤 지금 내용을 기억 */
export function diffAndRemember(fileId, schedule) {
  const all = loadSeen(); const f = all[fileId] || (all[fileId] = {}); const rowsSeen = f.rows || (f.rows = {});
  const prev = rowsSeen[schedule.sheet];
  const now = Object.fromEntries(schedule.items.map((i) => [itemKey(i), itemSig(i)]));
  const removed = [];
  schedule.items.forEach((i) => { i.change = !prev ? '' : !(itemKey(i) in prev) ? 'new' : prev[itemKey(i)] !== itemSig(i) ? 'changed' : ''; });
  if (prev) Object.keys(prev).filter((k) => !(k in now)).forEach((k) => removed.push(k.split('|').pop()));
  rowsSeen[schedule.sheet] = now; saveSeen(all);
  return { removed, first: !prev };
}

/**
 * 입고 초안: 화면에서 "포함"한 줄(picks = [{ productId, qty }])을 제품별로 합쳐 입고 화면으로 (재고는 바꾸지 않음)
 */
export function toReceivingDraft(schedule, warehouseId, picks) {
  const byProduct = new Map();
  picks.filter((x) => x.productId && x.qty > 0).forEach((x) => byProduct.set(x.productId, (byProduct.get(x.productId) || 0) + x.qty));
  const items = [...byProduct.entries()].map(([productId, qty]) => ({ productId, qty }));
  state.draft = { tab: 'in', type: 'IN_PO', items, warehouseId, refNo: unloadRef(schedule), from: `하역일정 ${schedule.sheet}`, memo: `하역 ${schedule.date} ${schedule.sheet}`.slice(0, 200) };
  return { items };
}

/** 하역 일정 → 입고 거래 표시 (참조번호) */
export const unloadRef = (sc) => `하역:${sc.sheet}`.slice(0, 60);

/**
 * 이 하역 일정으로 이미 입고한 거래 (취소되지 않은 것). 없으면 null
 * 참조번호 "하역:시트명" 또는 예전 방식 메모 "하역 날짜 시트명"으로 찾음
 */
export async function findReceipt(sc) {
  const from = new Date(); from.setDate(from.getDate() - 400);
  const ref = unloadRef(sc);
  const lines = (await ledgerBetween(dateString(from), '9999-12-31')).filter((l) => l.kind === 'IN' && l.cancelled !== 'Y' && !l.originTxnId
    && (l.refNo === ref || (String(l.memo || '').startsWith('하역 ') && String(l.memo).endsWith(` ${sc.sheet}`))));
  if (!lines.length) return null;
  const byTxn = new Map();
  lines.forEach((l) => { if (!byTxn.has(l.txnId)) byTxn.set(l.txnId, []); byTxn.get(l.txnId).push(l); });
  const txns = [...byTxn.entries()].map(([txnId, ls]) => ({ txnId, lines: ls, bizDate: ls[0].bizDate, warehouseId: ls[0].warehouseId, type: ls[0].type, memo: ls[0].memo, total: ls.reduce((a, l) => a + Number(l.qty || 0), 0) }));
  return { txns, total: txns.reduce((a, t) => a + t.total, 0) };
}

/**
 * 입고 수정: 원래 입고 거래를 취소하고 고친 수량으로 다시 입고 (거래 내역에 취소·재입고가 남음)
 * items = [{ productId, qty }] (0이면 뺌), allowNegative: 취소로 재고가 마이너스가 될 때
 */
export async function reviseReceipt(sc, txn, items, { warehouseId, allowNegative = false, requestId } = {}) {
  const keep = items.filter((x) => x.productId && x.qty > 0);
  await cancelTxn(txn.txnId, `하역 입고 수정 (${sc.sheet})`, { allowNegative });
  if (!keep.length) return null;
  return postInOut({
    type: txn.type || 'IN_PO', warehouseId: warehouseId || txn.warehouseId, bizDate: txn.bizDate, refNo: unloadRef(sc),
    memo: `${txn.memo || `하역 ${sc.date} ${sc.sheet}`} (수정)`.slice(0, 200), items: keep, requestId, allowNegative: true,
  });
}
