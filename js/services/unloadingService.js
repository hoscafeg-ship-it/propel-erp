// 하역일정: 구글 드라이브(또는 내 PC)의 하역일정 엑셀에서 시트(일정)마다 표를 읽어 보여 줍니다.
// 파일은 사진 때문에 크므로 utils/xlsxRange.js 로 시트 목록과 보려는 시트만 받습니다.
// 시트 구조 (회사 양식): 1~3행 "2026. 12. 01 (화) 석적창고 오전 10시" / "1x 20F' + 합차 (3 팔레트)" / "하역참여인원 : …",
// 머리글 "제품명 | 모델번호 | 제품수량 | 카톤박스/팔레트 | 비고", 그 아래 구간 줄("1 X 20F'")·품목 줄·소계 줄.
// 재고는 바꾸지 않습니다. "입고 초안"은 입고 화면에 품목을 넘길 뿐이고, 직원이 입고 처리를 눌러야 반영됩니다.
import { state } from '../core/state.js';
import { driveApi, ApiError } from './api.js';
import { getSetting, setSetting } from './dbService.js';
import { resolve } from './dictionaryService.js';
import { openZip, listSheets, readSheetRows, blobSource } from '../utils/xlsxRange.js';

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

/** 시트 하나 읽어 일정으로 (한 번 읽은 시트는 파일이 바뀌기 전까지 기억) */
export async function readSchedule(sheetName) {
  if (!book) throw new ApiError('validation', '파일을 먼저 열어 주세요.');
  const sheet = book.sheets.find((s) => s.name === sheetName);
  if (!sheet) throw new ApiError('validation', `시트 "${sheetName}"이(가) 없습니다.`);
  if (!book.rows.has(sheetName)) book.rows.set(sheetName, await readSheetRows(book.zip, sheet));
  return parseSchedule(book.rows.get(sheetName), sheetName);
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
  return state.warehouses.find((w) => w.name && t.includes(w.name)) || null;
}

/** 2차원 배열 → { date, warehouse, time, title, container, people[], sections[{ name, items, total }], items[], warnings[] } */
export function parseSchedule(rows, sheetName = '') {
  const cell = (r, c) => clean(rows[r]?.[c]);
  const rowText = (r) => (rows[r] || []).map(clean).filter(Boolean);
  const out = { sheet: sheetName, date: sheetDate(sheetName), title: '', warehouse: null, time: '', container: '', people: [], sections: [], items: [], warnings: [] };
  // 머리글 행: '모델'과 '수량'이 함께 있는 행 (앞쪽 15행 중)
  let head = -1; const col = {};
  for (let r = 0; r < Math.min(rows.length, 15); r += 1) {
    const cs = (rows[r] || []).map(clean);
    if (cs.some((c) => c.includes('모델')) && cs.some((c) => c.includes('수량'))) {
      head = r;
      cs.forEach((c, i) => {
        const k = c.replace(/\s/g, '');
        if (col.name == null && k.includes('제품명')) col.name = i;
        else if (col.model == null && k.includes('모델')) col.model = i;
        else if (col.qty == null && k.includes('수량')) col.qty = i;
        else if (col.cartons == null && (k.includes('카톤') || k.includes('팔레트') || k.includes('박스'))) col.cartons = i;
        else if (col.note == null && k.includes('비고')) col.note = i;
      });
      break;
    }
  }
  // 머리글 위: 제목(날짜·창고·시각), 컨테이너 구성, 하역 인원
  for (let r = 0; r < (head < 0 ? Math.min(rows.length, 6) : head); r += 1) {
    const t = rowText(r).join(' ');
    if (!t) continue;
    const dm = t.match(/(20\d{2})\s*[.\-/년]\s*(\d{1,2})\s*[.\-/월]\s*(\d{1,2})/);
    if (dm && !out.title) {
      out.title = t;
      out.date = `${dm[1]}-${dm[2].padStart(2, '0')}-${dm[3].padStart(2, '0')}`;
      out.warehouse = findWarehouse(t);
      const tm = t.match(/(오전|오후)\s*\d{1,2}\s*시(\s*\d{1,2}\s*분)?|\b\d{1,2}:\d{2}\b/);
      out.time = tm ? tm[0].replace(/\s+/g, ' ') : '';
    } else if (/참여|인원/.test(t)) {
      out.people = t.replace(/^.*?[:：]/, '').split(/[,，、/]/).map(clean).filter(Boolean);
    } else if (!out.container) out.container = t;
  }
  if (!out.title) out.warnings.push('맨 위에서 날짜(예: 2026. 12. 01)를 찾지 못해 시트 이름의 날짜를 썼습니다.');
  if (out.title && !out.warehouse) out.warnings.push('제목에서 창고 이름을 찾지 못했습니다. 입고할 창고를 직접 골라 주세요.');
  if (head < 0) { out.warnings.push('표 머리글(제품명·모델번호·제품수량)을 찾지 못해 품목을 읽지 못했습니다.'); return out; }

  let section = { name: '', items: [], total: null };
  const pushSection = () => { if (section.items.length || section.name) out.sections.push(section); };
  for (let r = head + 1; r < rows.length; r += 1) {
    const name = cell(r, col.name); const model = cell(r, col.model);
    const qtyRaw = cell(r, col.qty).replace(/,/g, ''); const cartons = col.cartons != null ? cell(r, col.cartons) : '';
    const note = col.note != null ? cell(r, col.note) : '';
    const any = rowText(r);
    if (!any.length) continue;
    if (!model && !qtyRaw && any.length === 1) { // 구간 줄 (가로로 합친 칸이라 글자가 한 칸에만): "1 X 20F'", "합차(5톤 또는 11톤) - 3 팔레트"
      pushSection(); section = { name: any.join(' '), items: [], total: null }; continue;
    }
    if (!name && !model) { section.total = Number(qtyRaw) || null; continue; } // 소계 줄
    const qty = /^\d+(\.\d+)?$/.test(qtyRaw) ? Number(qtyRaw) : null;
    const m = model ? resolve(model) : { product: null, method: '미매칭' };
    const hit = m.product ? m : resolve(name);
    const item = {
      row: r + 1, section: section.name, name, model, qty, qtyRaw, cartons, note,
      product: hit.product || null, method: hit.product ? (m.product ? m.method : `제품명 ${hit.method}`) : (m.candidates ? '후보 여러 개' : '미매칭'), candidates: m.candidates || hit.candidates || null,
    };
    if (qty == null) out.warnings.push(`${r + 1}행 ${model || name}: 수량 "${qtyRaw}"이(가) 숫자가 아닙니다.`);
    section.items.push(item); out.items.push(item);
  }
  pushSection();
  out.sections.forEach((s) => {
    const sum = s.items.reduce((a, i) => a + (i.qty || 0), 0);
    if (s.total != null && s.total !== sum) out.warnings.push(`"${s.name || '표'}" 소계 ${s.total}와 품목 합계 ${sum}가 다릅니다.`);
  });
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

/** 입고 초안: 제품을 찾은 품목만 수량을 합쳐 입고 화면으로 (재고는 바꾸지 않음) */
export function toReceivingDraft(schedule, warehouseId) {
  const byProduct = new Map();
  schedule.items.filter((i) => i.product && i.qty > 0).forEach((i) => byProduct.set(i.product.id, (byProduct.get(i.product.id) || 0) + i.qty));
  const items = [...byProduct.entries()].map(([productId, qty]) => ({ productId, qty }));
  const skipped = schedule.items.filter((i) => !i.product || !(i.qty > 0));
  state.draft = { tab: 'in', type: 'IN_PO', items, warehouseId, from: `하역일정 ${schedule.sheet}`, memo: `하역 ${schedule.date} ${schedule.sheet}`.slice(0, 200) };
  return { items, skipped };
}
