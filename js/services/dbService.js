// 데이터베이스(구글 스프레드시트) 찾기·만들기·불러오기, 설정값, 순번 발급, 시스템 로그
import { APP, STORAGE } from '../core/config.js';
import { SHEET, SEED, columnsOf, objectToRow, requiredSheets, ledgerSheet, isLedgerSheet } from '../core/schema.js';
import { state, notifyStateChange } from '../core/state.js';
import { sheetsApi, driveApi, table, useSpreadsheet, ApiError } from './api.js';
import { nowString } from '../utils/formatter.js';
import { formatSeqId, timeId } from '../utils/idGenerator.js';

const DB_PROP = { key: 'propelErpDb', value: 'main' };

/** 저장된 ID → 드라이브 검색 순서로 기존 DB를 찾음. 없으면 null */
export async function findExistingDb() {
  const saved = localStorage.getItem(STORAGE.spreadsheetId);
  if (saved) {
    try { return await sheetsApi.meta(saved); }
    catch (e) {
      if (e.status !== 404 && e.status !== 403) throw e;
      localStorage.removeItem(STORAGE.spreadsheetId);
    }
  }
  const files = await driveApi.findByAppProperty(DB_PROP.key, DB_PROP.value);
  return files.length ? sheetsApi.meta(files[0].id) : null;
}

/** 새 DB 생성: 모든 시트 + 머리글 + 초기 데이터 */
export async function createDb() {
  const names = requiredSheets();
  const ss = await sheetsApi.create(APP.dbTitle, names);
  useSpreadsheet(ss.spreadsheetId);
  await driveApi.setAppProperties(ss.spreadsheetId, { [DB_PROP.key]: DB_PROP.value, schemaVersion: String(APP.schemaVersion) });

  const now = nowString();
  const who = state.user?.email || '';
  const data = names.map((n) => ({ range: table.headerRange(n), values: [columnsOf(n).map((c) => c.header)] }));
  data.push({ range: `${table.quote(SHEET.CODES)}!A2`, values: SEED.codes.map(([g, code, name, sort]) => [g, code, name, sort, 'Y']) });
  data.push({
    range: `${table.quote(SHEET.WAREHOUSES)}!A2`,
    values: SEED.warehouses.map((w) => objectToRow(SHEET.WAREHOUSES, {
      ...w, active: 'Y', createdAt: now, createdBy: who, updatedAt: now, updatedBy: who, version: 1,
    })),
  });
  data.push({ range: `${table.quote(SHEET.SETTINGS)}!A2`, values: SEED.settings });
  data.push({ range: `${table.quote(SHEET.USERS)}!A2`, values: [['U001', who, state.user?.name || '', 'ADMIN', 'Y', now]] });
  await sheetsApi.batchUpdate(data);
  await writeLog('시스템', 'DB', ss.spreadsheetId, `데이터베이스 생성 (스키마 버전 ${APP.schemaVersion})`);
  return sheetsApi.meta(ss.spreadsheetId);
}

/** DB 연결: 구조 점검(올해 원장 시트 자동 추가) 후 기준정보를 불러옴 */
export async function connectDb(meta) {
  useSpreadsheet(meta.spreadsheetId);
  if (!state.demo) localStorage.setItem(STORAGE.spreadsheetId, meta.spreadsheetId);
  state.db = { id: meta.spreadsheetId, url: meta.spreadsheetUrl, title: meta.properties?.title || APP.dbTitle };
  state.sheetTitles = (meta.sheets || []).map((s) => s.properties.title);
  await ensureStructure();
  await loadAll();
}

export function disconnectDb() {
  if (!state.demo) localStorage.removeItem(STORAGE.spreadsheetId);
  state.db = null;
}

/**
 * 구조 점검: 빠진 시트를 만들고 머리글이 다르면 보고합니다.
 * 기존 데이터는 절대 수정하지 않습니다.
 */
export async function ensureStructure() {
  const report = { added: [], headerMismatch: [] };
  const missing = requiredSheets().filter((n) => !state.sheetTitles.includes(n));
  if (missing.length) {
    await sheetsApi.addSheets(missing);
    await sheetsApi.batchUpdate(missing.map((n) => ({ range: table.headerRange(n), values: [columnsOf(n).map((c) => c.header)] })));
    if (missing.includes(SHEET.SETTINGS)) {
      await sheetsApi.update(`${table.quote(SHEET.SETTINGS)}!A2`, SEED.settings);
    }
    state.sheetTitles.push(...missing);
    report.added = missing;
    await writeLog('시스템', 'DB', state.db?.id, `시트 추가: ${missing.join(', ')}`);
  }
  report.seeded = await ensureSeedRows();
  const check = state.sheetTitles.filter((n) => columnsOf(n));
  const heads = await sheetsApi.batchGet(check.map((n) => `${table.quote(n)}!1:1`));
  const headerFixes = [];
  heads.forEach((rows, i) => {
    const expected = columnsOf(check[i]).map((c) => c.header);
    const actual = (rows[0] || []).map((h) => String(h ?? ''));
    if (expected.every((h, j) => actual[j] === h)) return;
    // 새 버전에서 맨 뒤에 추가된 열만 빠진 경우: 머리글만 보충 (기존 데이터 영향 없음)
    const prefixOk = actual.length < expected.length && actual.every((h, j) => h === expected[j]);
    if (prefixOk) headerFixes.push({ range: table.headerRange(check[i]), values: [expected] });
    else report.headerMismatch.push(check[i]);
  });
  if (headerFixes.length) {
    await sheetsApi.batchUpdate(headerFixes);
    report.columnsAdded = headerFixes.length;
    await writeLog('시스템', 'DB', state.db?.id, `새 열 머리글 보충: 시트 ${headerFixes.length}개`);
  }
  return report;
}

/** 새 버전에서 추가된 코드·설정 행을 기존 DB에 보충 (기존 행은 건드리지 않음) */
async function ensureSeedRows() {
  const [codes, settings] = await table.readMany([SHEET.CODES, SHEET.SETTINGS]);
  const haveCode = new Set(codes.map((c) => `${c.group}|${c.code}`));
  const missingCodes = SEED.codes.filter(([g, code]) => !haveCode.has(`${g}|${code}`));
  const haveSetting = new Set(settings.map((s) => s.key));
  const missingSettings = SEED.settings.filter(([k]) => !haveSetting.has(k));
  if (missingCodes.length) await table.append(SHEET.CODES, missingCodes.map(([group, code, name, sortOrder]) => ({ group, code, name, sortOrder, active: 'Y' })));
  if (missingSettings.length) await table.append(SHEET.SETTINGS, missingSettings.map(([key, value, description]) => ({ key, value, description })));
  return missingCodes.length + missingSettings.length;
}

/** 원장 시트가 없으면 만듦 (연도별) */
export async function ensureLedgerSheet(year) {
  const name = ledgerSheet(year);
  if (state.sheetTitles.includes(name)) return name;
  await sheetsApi.addSheets([name]);
  await sheetsApi.update(table.headerRange(name), [columnsOf(name).map((c) => c.header)]);
  state.sheetTitles.push(name);
  return name;
}

/** 화면에서 자주 쓰는 기준정보를 한 번에 읽음 */
export async function loadAll() {
  const [products, warehouses, codes, stock, settings, dictionary] = await table.readMany([
    SHEET.PRODUCTS, SHEET.WAREHOUSES, SHEET.CODES, SHEET.STOCK, SHEET.SETTINGS, SHEET.DICTIONARY,
  ]);
  state.dictionary = dictionary;
  state.orderCache = null; // 주문상세 보관본도 새로 읽도록
  state.rma = null; state.inspections = null; state.rentals = null; state.rentalItems = null; state.assets = null;
  state.products = products;
  state.warehouses = warehouses.sort((a, b) => a.sortOrder - b.sortOrder);
  state.codes = {};
  // 사용 중지 코드도 지난 기록의 이름 표시를 위해 보관 (선택 상자에서는 active 로 걸러 씀)
  state.allCodes = codes;
  codes.filter((c) => c.active !== 'N').sort((a, b) => a.sortOrder - b.sortOrder).forEach((c) => {
    (state.codes[c.group] ||= []).push(c);
  });
  state.stock = stock;
  state.settings = settings;
  state.ledger.clear(); // 새로고침하면 다른 직원이 처리한 거래도 다시 읽도록 원장 보관본을 비움
  state.loadedAt = new Date();
  notifyStateChange();
}

export const ledgerSheetsAvailable = () => state.sheetTitles.filter(isLedgerSheet).sort();
export const currentLedgerSheet = () => ledgerSheet();

export function codeName(group, code) {
  return state.codes[group]?.find((c) => c.code === code)?.name
    || state.allCodes?.find((c) => c.group === group && c.code === code)?.name || code || '';
}

export function getSetting(key) {
  return state.settings.find((s) => s.key === key)?.value ?? '';
}

/** 설정값 저장 (잠금 불필요한 일반 설정용: 발주 기준일 등) */
export async function setSetting(key, value) {
  const row = state.settings.find((s) => s.key === key);
  if (!row) throw new ApiError('schema', `SYS_설정 시트에 '${key}' 행이 없습니다. 설정에서 구조 점검을 실행해 주세요.`);
  await sheetsApi.update(`${table.quote(SHEET.SETTINGS)}!B${row._row}`, [[String(value)]]);
  state.settings = state.settings.map((s) => (s.key === key ? { ...s, value: String(value) } : s));
  await writeLog('설정', 'SYS_설정', key, `${key}: ${row.value} → ${value}`);
}

/**
 * 순번 발급 (예: 마지막제품번호 → P000001). 반드시 withLock 안에서 호출하세요.
 * 시트의 최신 값을 다시 읽어서 증가시키므로 다른 사용자와 번호가 겹치지 않습니다.
 */
export async function nextSequence(settingKey, prefix, width) {
  const settings = await table.read(SHEET.SETTINGS);
  const row = settings.find((s) => s.key === settingKey);
  if (!row) throw new ApiError('schema', `SYS_설정 시트에 '${settingKey}' 행이 없습니다.`);
  const next = (Number(row.value) || 0) + 1;
  await sheetsApi.update(`${table.quote(SHEET.SETTINGS)}!B${row._row}`, [[String(next)]]);
  return formatSeqId(prefix, next, width);
}

/** 코드 추가 (상호 등). 코드는 접두어 + 2자리 자동 */
export async function addCode(group, name, prefix) {
  const clean = String(name || '').trim();
  if (!clean) throw new ApiError('validation', '이름을 입력해 주세요.');
  const codes = (await table.read(SHEET.CODES)).filter((c) => c.group === group);
  if (codes.some((c) => c.name === clean)) throw new ApiError('validation', '같은 이름이 이미 있습니다.');
  const max = codes.reduce((m, c) => Math.max(m, Number(String(c.code).replace(prefix, '')) || 0), 0);
  const row = { group, code: `${prefix}${String(max + 1).padStart(2, '0')}`, name: clean, sortOrder: max + 1, active: 'Y' };
  await table.append(SHEET.CODES, [row]);
  await writeLog('설정', '코드마스터', row.code, `${group} 추가: ${clean}`);
  await loadAll();
  return row;
}

/** 코드 이름 변경·사용 중지 (코드값은 바뀌지 않으므로 지난 거래 기록은 그대로) */
export async function updateCode(group, code, patch) {
  const codes = await table.read(SHEET.CODES);
  const row = codes.find((c) => c.group === group && c.code === code);
  if (!row) throw new ApiError('validation', '코드를 찾을 수 없습니다.');
  await table.writeRow(SHEET.CODES, row._row, { ...row, ...patch });
  await writeLog('설정', '코드마스터', code, `${group} 변경: ${JSON.stringify(patch)}`);
  await loadAll();
}

/** 순번 여러 개를 한 번에 예약하고 첫 번호를 돌려줌. 반드시 withLock 안에서 호출. */
export async function reserveSequence(settingKey, count) {
  const settings = await table.read(SHEET.SETTINGS);
  const row = settings.find((s) => s.key === settingKey);
  if (!row) throw new ApiError('schema', `SYS_설정 시트에 '${settingKey}' 행이 없습니다.`);
  const first = (Number(row.value) || 0) + 1;
  await sheetsApi.update(`${table.quote(SHEET.SETTINGS)}!B${row._row}`, [[String(first + count - 1)]]);
  return first;
}

/** 시스템 로그 기록. 실패해도 본 작업을 막지 않습니다. */
export async function writeLog(category, target, targetId, detail) {
  try {
    await table.append(SHEET.LOGS, [{
      id: timeId('L'), at: nowString(), user: state.user?.email || '', category, target, targetId: targetId || '', detail,
    }]);
  } catch (e) {
    console.warn('로그 기록 실패', e);
  }
}

export async function readLogsFor(targetId) {
  const logs = await table.read(SHEET.LOGS);
  return logs.filter((l) => l.targetId === targetId).reverse();
}

/** 드라이브에 DB 사본 저장 (백업) */
export async function backupDb() {
  if (!state.db) throw new ApiError('no_db', '연결된 데이터베이스가 없습니다.');
  const name = `${APP.dbTitle} 백업 ${nowString().replace(/[: ]/g, '-')}`;
  const copy = await driveApi.copy(state.db.id, name, { [DB_PROP.key]: 'backup' });
  await writeLog('시스템', 'DB', state.db.id, `백업 생성: ${name}`);
  await markBackup();
  return copy;
}

// ---------- 백업 알림 ----------
export const BACKUP_REMIND_DAYS = 7; // 마지막 백업 후 이만큼 지나면 대시보드에 알림

/** 마지막 백업 시각 기록. 백업 자체는 이미 끝났으므로 기록 실패가 백업을 실패로 만들지 않게 함 */
async function markBackup() {
  const row = state.settings.find((s) => s.key === '마지막백업일시');
  if (!row) { console.warn('SYS_설정에 마지막백업일시 행이 없어 기록하지 못함 (구조 점검으로 보충됨)'); return; }
  const at = nowString();
  try {
    await sheetsApi.update(`${table.quote(SHEET.SETTINGS)}!B${row._row}`, [[at]]);
    state.settings = state.settings.map((s) => (s.key === '마지막백업일시' ? { ...s, value: at } : s));
  } catch (e) {
    // 백업 사본은 이미 만들어졌으므로 오류를 올리지 않음 (다음 백업 때 다시 기록됨)
    console.warn('마지막 백업 시각 기록 실패', e);
  }
}

/** 백업 알림 상태: { last: '일시' | '', days: 지난 일수 | null, due: 알림 필요 여부 } */
export function backupStatus(now = new Date()) {
  const last = getSetting('마지막백업일시');
  if (!last) return { last: '', days: null, due: true };
  const t = new Date(last.replace(' ', 'T'));
  const days = Number.isNaN(t.getTime()) ? null : Math.floor((now - t) / 864e5);
  return { last, days, due: days == null || days >= BACKUP_REMIND_DAYS };
}

