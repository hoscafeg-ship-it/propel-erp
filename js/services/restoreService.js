// 백업 불러오기(복원): 백업 사본의 내용을 지금 쓰는 장부에 덮어씁니다.
// 장부 파일 자체(주소)는 그대로 두고 내용만 바꾸므로, 다른 직원은 따로 연결을 바꿀 필요가 없습니다.
//
// 순서 (중간에 실패하면 멈춤):
//   1. 고른 백업이 PROPEL 장부인지 확인, 시트마다 줄 수 미리보기
//   2. 지금 장부를 "복원 전 자동 백업" 사본으로 저장 (실패하면 아무것도 바꾸지 않음)
//   3. 잠금 안에서: 시트마다 2행부터 값 지우고 백업 내용을 씀
//      - 머리글은 지금 장부 것을 유지하고, 열 이름으로 맞춰 씀 (예전 백업에 없던 새 열은 빈칸)
//      - 백업에 없는 시트(백업 뒤에 생긴 기능)는 비움
//      - 시스템로그는 지우지 않음 (복원 기록이 남도록)
//      - 잠금(LOCK) 줄은 그대로, "마지막○○번호"는 지금 값과 백업 값 중 큰 값 (번호가 겹치지 않게)
//   4. 다시 읽어 줄 수가 백업과 같은지 확인
import { SHEET, requiredSheets, columnsOf, isLedgerSheet } from '../core/schema.js';
import { state, notifyStateChange } from '../core/state.js';
import { table, withLock, sheetsApi, driveApi, useSpreadsheet, ApiError } from './api.js';
import { writeLog, backupDb, loadAll, ensureStructure } from './dbService.js';

export const RESTORE_WORD = '백업 복원';
const SKIP = new Set([SHEET.LOGS]);
const CHUNK = 2000; // 한 번에 쓰는 줄 수

const filled = (r) => (r || []).some((v) => String(v ?? '') !== '');

/** 내가 만든 백업 사본 목록 (최근 것부터) */
export async function listBackups() {
  const files = await driveApi.findByAppProperty('propelErpDb', 'backup', 30);
  return files.filter((f) => f.id !== state.db?.id);
}

/** 백업 읽기: 시트 이름 → { header, rows } */
async function readBackup(id) {
  const meta = await sheetsApi.meta(id);
  const titles = (meta.sheets || []).map((s) => s.properties.title);
  if (!titles.includes(SHEET.SETTINGS) || !titles.includes(SHEET.PRODUCTS)) {
    throw new ApiError('validation', '고른 파일은 PROPEL 장부 백업이 아닙니다 (설정·제품 시트가 없음).');
  }
  const names = titles.filter((t) => !SKIP.has(t) && (requiredSheets().includes(t) || isLedgerSheet(t)));
  const values = await sheetsApi.batchGetFrom(id, names.map((n) => `${table.quote(n)}!A1:ZZ`));
  const map = new Map();
  names.forEach((n, i) => {
    const [header = [], ...rows] = values[i];
    map.set(n, { header: header.map((h) => String(h ?? '').trim()), rows: rows.filter(filled) });
  });
  return { title: meta.properties?.title || '', sheets: map };
}

/** 미리보기: 시트마다 지금 줄 수 → 복원 후 줄 수 */
export async function previewRestore(id) {
  const b = await readBackup(id);
  const now = state.sheetTitles.filter((t) => !SKIP.has(t) && (requiredSheets().includes(t) || isLedgerSheet(t)));
  const all = [...new Set([...now, ...b.sheets.keys()])].sort((x, y) => Number(isLedgerSheet(x)) - Number(isLedgerSheet(y)) || x.localeCompare(y));
  const cur = await table.rawRanges(now.map((n) => `${table.quote(n)}!A2:A`));
  const curCount = new Map(now.map((n, i) => [n, cur[i].filter((r) => String(r?.[0] ?? '') !== '').length]));
  return {
    title: b.title,
    sheets: all.map((n) => ({ sheet: n, now: curCount.get(n) ?? 0, after: b.sheets.get(n)?.rows.length ?? 0, inBackup: b.sheets.has(n) })),
    backup: b,
  };
}

/** 백업 행을 지금 장부의 열 순서로 맞춤 */
function remap(sheet, src, curHeader) {
  const idx = curHeader.map((h) => src.header.indexOf(h));
  return src.rows.map((r) => idx.map((i) => (i < 0 ? '' : r[i] ?? '')));
}

/** 설정 시트: LOCK 줄은 지금 것 그대로 같은 자리, 마지막○○번호는 큰 값 */
function mergeSettings(backRows, curRows, curHeader) {
  const lockIdx = curRows.findIndex((r) => r[0] === 'LOCK');
  const lockRow = lockIdx >= 0 ? curRows[lockIdx] : null;
  const curVal = new Map(curRows.map((r) => [r[0], r[1]]));
  const out = backRows.filter((r) => r[0] !== 'LOCK').map((r) => {
    if (/^마지막.*번호$/.test(String(r[0])) && curVal.has(r[0])) {
      const a = Number(r[1]) || 0; const c = Number(curVal.get(r[0])) || 0;
      return [r[0], String(Math.max(a, c)), ...r.slice(2)];
    }
    return r;
  });
  // 백업 뒤에 새로 생긴 설정 줄은 지금 값 유지
  const have = new Set(out.map((r) => r[0]));
  curRows.filter((r) => r[0] !== 'LOCK' && !have.has(r[0])).forEach((r) => out.push(r));
  if (lockRow) out.splice(Math.min(lockIdx, out.length), 0, lockRow);
  return out.map((r) => curHeader.map((_, i) => r[i] ?? ''));
}

/** 복원 실행. onStep(문구)으로 진행 상황 */
export async function restoreBackup(id, confirmWord, onStep = () => {}) {
  if (String(confirmWord || '').trim() !== RESTORE_WORD) throw new ApiError('validation', `확인 칸에 "${RESTORE_WORD}"를 정확히 입력해 주세요.`);
  onStep('백업 내용 읽는 중');
  const pv = await previewRestore(id);
  const b = pv.backup;

  onStep('지금 장부를 복원 전 사본으로 저장하는 중');
  const safety = await backupDb();

  onStep('백업 내용으로 바꾸는 중');
  await withLock('백업 복원', async () => {
    // 백업에만 있는 원장 시트(지난 연도)는 만들어 둠
    const missing = [...b.sheets.keys()].filter((n) => !state.sheetTitles.includes(n));
    if (missing.length) { await sheetsApi.addSheets(missing); state.sheetTitles.push(...missing); }
    const meta = await sheetsApi.metaFull();
    const info = new Map((meta.sheets || []).map((s) => [s.properties.title, { id: s.properties.sheetId, rows: s.properties.gridProperties?.rowCount || 0 }]));
    const targets = state.sheetTitles.filter((t) => !SKIP.has(t) && (requiredSheets().includes(t) || isLedgerSheet(t)) && info.has(t));
    const heads = await table.rawRanges(targets.map((n) => `${table.quote(n)}!A1:ZZ1`));
    const curSettings = (await table.rawRanges([`${table.quote(SHEET.SETTINGS)}!A2:Z`]))[0];

    const plan = targets.map((n, i) => {
      let curHeader = (heads[i][0] || []).map((h) => String(h ?? '').trim());
      if (!curHeader.length) curHeader = (columnsOf(n) || []).map((c) => c.header);
      const src = b.sheets.get(n);
      let rows = src ? remap(n, src, curHeader) : [];
      if (n === SHEET.SETTINGS) rows = mergeSettings(rows, curSettings, curHeader);
      return { n, curHeader, rows };
    });

    // 1) 2행부터 값 지우기 + 모자라는 줄 늘리기
    const reqs = [];
    plan.forEach(({ n, rows }) => {
      const { id: sid, rows: have } = info.get(n);
      if (have > 1) reqs.push({ updateCells: { range: { sheetId: sid, startRowIndex: 1, endRowIndex: have }, fields: 'userEnteredValue' } });
      const need = rows.length + 1 - have;
      if (need > 0) reqs.push({ appendDimension: { sheetId: sid, dimension: 'ROWS', length: need + 10 } });
    });
    if (reqs.length) await sheetsApi.structure(reqs);

    // 2) 백업 내용 쓰기 (나눠서)
    const data = [];
    plan.forEach(({ n, rows }) => {
      for (let i = 0; i < rows.length; i += CHUNK) data.push({ range: `${table.quote(n)}!A${i + 2}`, values: rows.slice(i, i + CHUNK) });
    });
    for (let i = 0; i < data.length; i += 20) await sheetsApi.batchUpdate(data.slice(i, i + 20));
  });

  // 3) 다시 읽기
  onStep('다시 불러오는 중');
  useSpreadsheet(state.db.id); // 잠금 줄 위치를 다시 찾게 함
  state.ledger.clear();
  state.archiveCache = null;
  state.draft = null;
  await ensureStructure();
  await loadAll();

  // 4) 확인
  onStep('줄 수 확인하는 중');
  const after = await table.rawRanges(pv.sheets.map((s) => `${table.quote(s.sheet)}!A2:A`));
  const diff = pv.sheets.filter((s, i) => s.sheet !== SHEET.SETTINGS
    && after[i].filter((r) => String(r?.[0] ?? '') !== '').length !== s.after);
  await writeLog('시스템', 'DB', state.db?.id, `백업 복원: "${b.title}" (복원 전 사본 "${safety?.name || ''}")${diff.length ? ` · 줄 수 다름: ${diff.map((s) => s.sheet).join(', ')}` : ''}`);
  notifyStateChange();
  if (diff.length) {
    throw new ApiError('verify', `일부 시트의 줄 수가 백업과 다릅니다 (${diff.map((s) => s.sheet).join(', ')}). 복원 전 사본 "${safety?.name || ''}"이 드라이브에 있으니 다시 시도하거나 그 사본을 확인해 주세요.`);
  }
  return { title: b.title, safety, sheets: pv.sheets };
}
