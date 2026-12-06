// Google Sheets / Drive REST API 통신 계층.
// 화면과 업무 규칙은 이 파일의 함수만 사용하고 fetch 를 직접 호출하지 않습니다.
// (나중에 저장소를 바꿀 때 이 파일만 교체하면 됩니다.)
import { GOOGLE, LOCK } from '../core/config.js';
import { SHEET, columnsOf, rowToObject, objectToRow } from '../core/schema.js';
import { getToken, invalidateToken } from './auth.js';
import { uuid } from '../utils/idGenerator.js';

export class ApiError extends Error {
  constructor(code, message, status = 0) {
    super(message);
    this.name = 'ApiError';
    this.code = code;
    this.status = status;
  }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// 파일 올리기 주소 (config.js는 사용자가 클라이언트 ID를 넣는 파일이라 여기에 둠)
const UPLOAD_BASE = 'https://www.googleapis.com/upload/drive/v3/files';
const STATUS_MESSAGE = {
  400: '요청 형식이 올바르지 않습니다.',
  403: '이 파일에 접근할 권한이 없습니다.',
  404: '파일을 찾을 수 없습니다. 삭제되었거나 이 앱이 접근할 수 없는 파일입니다.',
  429: 'Google 요청 한도를 넘었습니다. 1분쯤 뒤 다시 시도해 주세요.',
};

async function request(url, options = {}, attempt = 0) {
  const token = await getToken();
  let res;
  try {
    res = await fetch(url, {
      ...options,
      headers: {
        Authorization: `Bearer ${token}`,
        ...(options.body ? { 'Content-Type': 'application/json' } : {}),
        ...(options.headers || {}),
      },
    });
  } catch {
    throw new ApiError('network', 'Google 서버에 연결할 수 없습니다. 인터넷 연결을 확인해 주세요.');
  }
  if (res.status === 401 && attempt === 0) {
    invalidateToken();
    return request(url, options, 1);
  }
  if ((res.status === 429 || res.status >= 500) && attempt < 2) {
    await sleep(1000 * (attempt + 1) + Math.random() * 500);
    return request(url, options, attempt + 1);
  }
  if (!res.ok) {
    let detail = '';
    try { detail = (await res.json()).error?.message || ''; } catch { /* 무시 */ }
    const base = STATUS_MESSAGE[res.status] || `Google API 오류가 발생했습니다 (${res.status}).`;
    throw new ApiError(res.status === 401 ? 'auth' : 'http', detail ? `${base} [${detail}]` : base, res.status);
  }
  return res.status === 204 ? null : res.json();
}

// ---------- 스프레드시트 선택 ----------
let spreadsheetId = null;
export function useSpreadsheet(id) { spreadsheetId = id; lockRow = null; }
export const currentSpreadsheetId = () => spreadsheetId;

const quote = (name) => `'${String(name).replace(/'/g, "''")}'`;
const sheetUrl = (path) => {
  if (!spreadsheetId) throw new ApiError('no_db', '연결된 데이터베이스가 없습니다.');
  return `${GOOGLE.sheetsBase}/${spreadsheetId}${path}`;
};

export function colLetter(n) {
  let s = '';
  while (n > 0) { const m = (n - 1) % 26; s = String.fromCharCode(65 + m) + s; n = Math.floor((n - 1) / 26); }
  return s;
}

// ---------- Sheets API ----------
export const sheetsApi = {
  create(title, sheetNames) {
    const body = {
      properties: { title, locale: 'ko_KR', timeZone: 'Asia/Seoul' },
      sheets: sheetNames.map((t, i) => ({ properties: { title: t, index: i, gridProperties: { frozenRowCount: 1 } } })),
    };
    return request(GOOGLE.sheetsBase, { method: 'POST', body: JSON.stringify(body) });
  },
  meta(id = spreadsheetId) {
    const fields = encodeURIComponent('spreadsheetId,spreadsheetUrl,properties.title,sheets.properties(sheetId,title)');
    return request(`${GOOGLE.sheetsBase}/${id}?fields=${fields}`);
  },
  addSheets(names) {
    const requests = names.map((t) => ({ addSheet: { properties: { title: t, gridProperties: { frozenRowCount: 1 } } } }));
    return request(sheetUrl(':batchUpdate'), { method: 'POST', body: JSON.stringify({ requests }) });
  },
  async batchGet(ranges) {
    const p = new URLSearchParams({ valueRenderOption: 'UNFORMATTED_VALUE', dateTimeRenderOption: 'FORMATTED_STRING' });
    ranges.forEach((r) => p.append('ranges', r));
    const res = await request(sheetUrl(`/values:batchGet?${p}`));
    return (res.valueRanges || []).map((v) => v.values || []);
  },
  update(range, values) {
    return request(sheetUrl(`/values/${encodeURIComponent(range)}?valueInputOption=RAW`), { method: 'PUT', body: JSON.stringify({ values }) });
  },
  batchUpdate(data) {
    return request(sheetUrl('/values:batchUpdate'), { method: 'POST', body: JSON.stringify({ valueInputOption: 'RAW', data }) });
  },
  append(range, values) {
    const q = 'valueInputOption=RAW&insertDataOption=INSERT_ROWS';
    return request(sheetUrl(`/values/${encodeURIComponent(range)}:append?${q}`), { method: 'POST', body: JSON.stringify({ values }) });
  },
  /** 수식 쓰기 (구글이 계산한 값을 함께 돌려받음) */
  updateFormula(range, values) {
    const q = 'valueInputOption=USER_ENTERED&includeValuesInResponse=true&responseValueRenderOption=UNFORMATTED_VALUE';
    return request(sheetUrl(`/values/${encodeURIComponent(range)}?${q}`), { method: 'PUT', body: JSON.stringify({ values }) });
  },
  // ---------- 연도별 보관에 쓰는 것 ----------
  /** 시트 크기(행×열, 구글이 1,000만 칸 한도에 세는 값)까지 포함한 정보 */
  metaFull(id = spreadsheetId) {
    const fields = encodeURIComponent('spreadsheetId,spreadsheetUrl,properties.title,sheets.properties(sheetId,title,gridProperties(rowCount,columnCount))');
    return request(`${GOOGLE.sheetsBase}/${id}?fields=${fields}`);
  },
  /** 다른 스프레드시트(보관 파일)에서 읽기 */
  async batchGetFrom(id, ranges) {
    const p = new URLSearchParams({ valueRenderOption: 'UNFORMATTED_VALUE', dateTimeRenderOption: 'FORMATTED_STRING' });
    ranges.forEach((r) => p.append('ranges', r));
    const res = await request(`${GOOGLE.sheetsBase}/${id}/values:batchGet?${p}`);
    return (res.valueRanges || []).map((v) => v.values || []);
  },
  /** 시트 구조 바꾸기 (시트 삭제, 행 삭제, 이름 바꾸기 등) */
  structure(requests, id = spreadsheetId) {
    return request(`${GOOGLE.sheetsBase}/${id}:batchUpdate`, { method: 'POST', body: JSON.stringify({ requests }) });
  },
  /** 시트 하나를 다른 스프레드시트로 통째로 복사 (구글 서버 안에서 복사되어 빠름) */
  copySheetTo(sheetId, destinationSpreadsheetId, srcId = spreadsheetId) {
    return request(`${GOOGLE.sheetsBase}/${srcId}/sheets/${sheetId}:copyTo`, { method: 'POST', body: JSON.stringify({ destinationSpreadsheetId }) });
  },
};

// ---------- Drive API ----------
export const driveApi = {
  async findByAppProperty(key, value, pageSize = 10) {
    const q = `appProperties has { key='${key}' and value='${value}' } and trashed=false`;
    const p = new URLSearchParams({ q, fields: 'files(id,name,modifiedTime,createdTime)', orderBy: 'modifiedTime desc', pageSize: String(pageSize) });
    const res = await request(`${GOOGLE.driveBase}?${p}`);
    return res.files || [];
  },
  setAppProperties(id, appProperties) {
    return request(`${GOOGLE.driveBase}/${id}?fields=id`, { method: 'PATCH', body: JSON.stringify({ appProperties }) });
  },
  copy(id, name, appProperties) {
    return request(`${GOOGLE.driveBase}/${id}/copy?fields=id,name,webViewLink`, { method: 'POST', body: JSON.stringify({ name, appProperties }) });
  },
  /** 폴더 만들기 (영수증 보관용) */
  createFolder(name, appProperties = {}, parents = []) {
    return request(`${GOOGLE.driveBase}?fields=id,name,webViewLink`, { method: 'POST', body: JSON.stringify({ name, mimeType: 'application/vnd.google-apps.folder', appProperties, ...(parents.length ? { parents } : {}) }) });
  },
  /** 파일 올리기 (multipart). parents 가 없으면 내 드라이브 최상위 */
  upload(blob, { name, mimeType, parents = [], appProperties = {} }) {
    const boundary = `propel${Date.now().toString(36)}${Math.random().toString(36).slice(2)}`;
    const meta = JSON.stringify({ name, mimeType, parents, appProperties });
    const body = new Blob([
      `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${meta}\r\n`,
      `--${boundary}\r\nContent-Type: ${mimeType}\r\n\r\n`, blob, `\r\n--${boundary}--`,
    ]);
    return request(`${UPLOAD_BASE}?uploadType=multipart&fields=id,name,mimeType,webViewLink,thumbnailLink`, { method: 'POST', body, headers: { 'Content-Type': `multipart/related; boundary=${boundary}` } });
  },
  /** 링크가 있는 사람은 볼 수 있게 (검색에는 안 나옴) */
  shareByLink(id) {
    return request(`${GOOGLE.driveBase}/${encodeURIComponent(id)}/permissions?fields=id`, { method: 'POST', body: JSON.stringify({ role: 'reader', type: 'anyone', allowFileDiscovery: false }) });
  },
  /** 파일 내용 (Blob) — 내가 올린 파일 미리보기용 */
  async fileBlob(id) {
    const token = await getToken();
    let res;
    try { res = await fetch(`${GOOGLE.driveBase}/${encodeURIComponent(id)}?alt=media`, { headers: { Authorization: `Bearer ${token}` } }); } catch { throw new ApiError('network', 'Google 서버에 연결할 수 없습니다. 인터넷 연결을 확인해 주세요.'); }
    if (!res.ok) throw new ApiError('http', STATUS_MESSAGE[res.status] || `파일을 열 수 없습니다 (${res.status}).`, res.status);
    return res.blob();
  },
  /** 파일 정보 (수정 시각·크기만 가볍게 확인할 때) */
  fileInfo(id) {
    return request(`${GOOGLE.driveBase}/${encodeURIComponent(id)}?fields=id,name,size,modifiedTime,mimeType,webViewLink&supportsAllDrives=true`);
  },
  /** 파일의 start ~ end-1 바이트만 받기 (큰 엑셀에서 사진을 건너뛰고 표만 읽을 때) */
  readRange(id, start, end) {
    return requestRange(`${GOOGLE.driveBase}/${encodeURIComponent(id)}?alt=media&supportsAllDrives=true`, start, end);
  },
};

/** 범위 다운로드. 서버가 범위를 무시하고 파일 전체를 보내려 하면 받지 않고 멈춤 (100MB를 통째로 받지 않게) */
async function requestRange(url, start, end, attempt = 0) {
  const token = await getToken();
  const ctrl = new AbortController();
  let res;
  try {
    res = await fetch(url, { headers: { Authorization: `Bearer ${token}`, Range: `bytes=${start}-${end - 1}` }, signal: ctrl.signal });
  } catch {
    throw new ApiError('network', 'Google 서버에 연결할 수 없습니다. 인터넷 연결을 확인해 주세요.');
  }
  if (res.status === 401 && attempt === 0) { invalidateToken(); return requestRange(url, start, end, 1); }
  if ((res.status === 429 || res.status >= 500) && attempt < 2) { await sleep(1000 * (attempt + 1)); return requestRange(url, start, end, attempt + 1); }
  if (res.status === 200) {
    const len = Number(res.headers.get('Content-Length') || 0);
    if (!len || len > end - start + 1024) {
      ctrl.abort();
      throw new ApiError('http', '구글 드라이브가 파일 일부만 받기를 지원하지 않아 읽지 않았습니다 (파일 전체를 받으면 너무 큽니다).', 200);
    }
  } else if (res.status !== 206) {
    let detail = '';
    try { detail = (await res.json()).error?.message || ''; } catch { /* 오류 본문이 없을 수 있음 */ }
    const base = STATUS_MESSAGE[res.status] || `Google API 오류가 발생했습니다 (${res.status}).`;
    throw new ApiError(res.status === 401 ? 'auth' : 'http', detail ? `${base} [${detail}]` : base, res.status);
  }
  return res.arrayBuffer();
}

// ---------- 표(시트) 단위 읽기/쓰기 ----------
const rangeOf = (sheet, from = 2, to = '') => `${quote(sheet)}!A${from}:${colLetter(columnsOf(sheet).length)}${to}`;

function parseStartRow(updatedRange) {
  const m = String(updatedRange || '').match(/![A-Z]+(\d+)/);
  return m ? Number(m[1]) : null;
}

/** 'A10:U12' 형식에서 마지막 행 번호 */
export function parseEndRow(updatedRange) {
  const m = String(updatedRange || '').match(/:[A-Z]+(\d+)$/) || String(updatedRange || '').match(/![A-Z]+(\d+)$/);
  return m ? Number(m[1]) : null;
}

export const table = {
  /** 시트 전체를 객체 배열로 읽음. 첫 열이 빈 행은 건너뜀 */
  async read(sheet) {
    return (await this.readMany([sheet]))[0];
  },
  async readMany(sheets) {
    const all = await sheetsApi.batchGet(sheets.map((s) => rangeOf(s)));
    return all.map((values, i) => values
      .map((row, r) => rowToObject(sheets[i], row, r + 2))
      .filter((_, r) => String(values[r]?.[0] ?? '') !== ''));
  },
  async readRow(sheet, rowNumber) {
    const [values] = await sheetsApi.batchGet([rangeOf(sheet, rowNumber, rowNumber)]);
    return values[0] ? rowToObject(sheet, values[0], rowNumber) : null;
  },
  writeRow(sheet, rowNumber, obj) {
    return sheetsApi.update(rangeOf(sheet, rowNumber, rowNumber), [objectToRow(sheet, obj)]);
  },
  /** 여러 행을 한 번에 덮어씀 (각 객체에 _row 필요) */
  writeRows(sheet, objects) {
    if (!objects.length) return Promise.resolve();
    return sheetsApi.batchUpdate(objects.map((o) => ({ range: rangeOf(sheet, o._row, o._row), values: [objectToRow(sheet, o)] })));
  },
  /** 행 범위 읽기. toRow 를 비우면 데이터 끝까지. 빈 행은 건너뜀 */
  async readRange(sheet, fromRow, toRow = '') {
    const [values] = await sheetsApi.batchGet([rangeOf(sheet, fromRow, toRow)]);
    return values.map((row, i) => rowToObject(sheet, row, fromRow + i)).filter((_, i) => String(values[i]?.[0] ?? '') !== '');
  },
  /** 여러 범위를 한 번의 호출로 읽고 원시 배열로 돌려줌 */
  rawRanges(ranges) { return sheetsApi.batchGet(ranges); },
  rangeOf,
  /** 한 열만 읽기 (예: 원장의 요청ID 중복 확인) */
  async readColumn(sheet, key) {
    const idx = columnsOf(sheet).findIndex((c) => c.key === key) + 1;
    const [values] = await sheetsApi.batchGet([`${quote(sheet)}!${colLetter(idx)}2:${colLetter(idx)}`]);
    return values.map((r) => String(r[0] ?? ''));
  },
  /** 행 추가. 저장된 행 번호(_row)를 붙여 돌려줌 */
  async append(sheet, objects) {
    if (!objects.length) return [];
    const res = await sheetsApi.append(`${quote(sheet)}!A1`, objects.map((o) => objectToRow(sheet, o)));
    const first = parseStartRow(res?.updates?.updatedRange);
    return objects.map((o, i) => ({ ...o, _row: first ? first + i : undefined }));
  },
  /** 행 객체 → 쓰기 요청 (다른 시트 쓰기와 한 번에 보내기 위해) */
  rowWrite(sheet, obj) { return { range: rangeOf(sheet, obj._row, obj._row), values: [objectToRow(sheet, obj)] }; },
  cellWrite(sheet, cell, value) { return { range: `${quote(sheet)}!${cell}`, values: [[value]] }; },
  batchWrite(data) { return data.length ? sheetsApi.batchUpdate(data) : Promise.resolve(); },
  /**
   * 버전 확인 후 수정 (다른 사람이 먼저 고쳤으면 거절).
   * original: 화면이 가지고 있던 행 (_row, idKey 값, version 포함)
   */
  async updateChecked(sheet, original, next, idKey = 'id') {
    const current = await this.readRow(sheet, original._row);
    if (!current || current[idKey] !== original[idKey]) {
      throw new ApiError('conflict', '시트의 데이터 위치가 바뀌었습니다. 새로고침한 뒤 다시 시도해 주세요.');
    }
    if (Number(current.version) !== Number(original.version)) {
      throw new ApiError('conflict', '다른 사용자가 먼저 수정했습니다. 새로고침해서 최신 내용을 확인한 뒤 다시 수정해 주세요.');
    }
    const saved = { ...next, [idKey]: original[idKey], version: Number(current.version) + 1, _row: original._row };
    await this.writeRow(sheet, original._row, saved);
    return saved;
  },
  headerRange: (sheet) => `${quote(sheet)}!A1`,
  quote,
};

// ---------- 동시 작업 잠금 ----------
// Google Sheets 에는 "조건부 쓰기"가 없으므로, SYS_설정 시트의 LOCK 행에
// "토큰|만료시각|작업명"을 쓰고 잠시 뒤 다시 읽어 내 토큰이 남아 있으면 잠금을 얻은 것으로 봅니다.
// 사용자가 수십 명 이하인 환경을 위한 방식입니다. (README 의 한계 설명 참고)
let lockRow = null;

async function findLockRow() {
  if (lockRow) return lockRow;
  const [values] = await sheetsApi.batchGet([`${quote(SHEET.SETTINGS)}!A2:A`]);
  const idx = values.findIndex((r) => r[0] === 'LOCK');
  if (idx < 0) throw new ApiError('schema', 'SYS_설정 시트에 LOCK 행이 없습니다. 설정 화면에서 구조 점검을 실행해 주세요.');
  lockRow = idx + 2;
  return lockRow;
}

async function readLock(range) {
  const [values] = await sheetsApi.batchGet([range]);
  const raw = String(values[0]?.[0] ?? '');
  if (!raw) return null;
  const [token, exp, label] = raw.split('|');
  return { token, expires: Number(exp) || 0, label: label || '' };
}

export async function withLock(label, fn) {
  const range = `${quote(SHEET.SETTINGS)}!B${await findLockRow()}`;
  const token = uuid();
  const started = Date.now();
  let holder = null;
  for (;;) {
    holder = await readLock(range);
    if (!holder || holder.expires < Date.now()) {
      await sheetsApi.update(range, [[`${token}|${Date.now() + LOCK.ttlMs}|${label}`]]);
      await sleep(LOCK.settleMs);
      const check = await readLock(range);
      if (check?.token === token) break;
      holder = check;
    }
    if (Date.now() - started > LOCK.maxWaitMs) {
      throw new ApiError('lock_timeout', `다른 작업(${holder?.label || '알 수 없음'})이 진행 중입니다. 잠시 후 다시 시도해 주세요.`);
    }
    await sleep(500 + Math.random() * 500);
  }
  try {
    return await fn();
  } finally {
    try {
      const cur = await readLock(range);
      if (cur?.token === token) await sheetsApi.update(range, [['']]);
    } catch (e) { console.warn('잠금 해제 실패 (만료 후 자동 해제됨)', e); }
  }
}
