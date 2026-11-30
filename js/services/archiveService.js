// 연도별 보관: 구글 시트는 파일 하나에 1,000만 칸까지라, 지난 연도의 원장·주문 상세·시스템 로그를
// 별도 보관 파일("PROPEL ERP 보관 2026")로 옮겨 본 파일을 가볍게 유지합니다.
//
// 순서 (중간에 실패하면 본 파일은 그대로):
//   1. 점검: 그해가 끝나고 3개월 지났는지, 이미 보관했는지, 주문 상세·로그가 연도 순서대로 쌓였는지
//   2. 본 파일 전체 백업 사본
//   3. 보관 파일 만들기 → 원장 시트·주문 상세·로그를 구글 서버 안에서 복사(copyTo)
//   4. 보관 파일을 다시 읽어 줄 수·수량 합계가 원본과 같은지 확인
//   5. 그해 말 재고를 이월재고 시트에 기록 (재고 재계산 = 이월재고 + 그 뒤 원장)
//   6. 잠금 안에서 본 파일의 원장 시트 삭제, 주문 상세·로그의 그해 줄 삭제, 보관 위치 기록
import { SHEET, ledgerSheet, columnsOf, rowToObject } from '../core/schema.js';
import { state, notifyStateChange } from '../core/state.js';
import { APP, GOOGLE } from '../core/config.js';
import { table, withLock, ApiError, sheetsApi, driveApi, colLetter } from './api.js';
import { writeLog, backupDb, loadAll } from './dbService.js';
import { archivedYears, getLedger } from './transactionService.js';
import { nowString, dateString } from '../utils/formatter.js';

export const CELL_LIMIT = 10_000_000;
export const GRACE_MONTHS = 3; // 그해가 끝나고 이만큼 지나야 보관 가능 (연초 반품·중복 출고 확인에 필요)
const who = () => state.user?.email || '';
const q = (n) => table.quote(n);
const col = (sheet, key) => colLetter(columnsOf(sheet).findIndex((c) => c.key === key) + 1);

/** 보관할 수 있는 날: 그다음 해 4월 1일 */
export const eligibleFrom = (year) => `${year + 1}-${String(1 + GRACE_MONTHS).padStart(2, '0')}-01`;

/** 시트가 연도 순서대로 쌓였을 때, 그해(이하) 줄이 끝나는 행 번호 (머리글 1행) */
function lastRowOfYear(dates, year) {
  let last = 1; let mixed = false;
  dates.forEach((d, i) => {
    const y = Number(String(d?.[0] || '').slice(0, 4));
    if (!y) return;
    if (y <= year) { if (last !== i + 1) mixed = true; last = i + 2; }
  });
  // 그해 줄 사이에 다음 해 줄이 끼어 있으면(순서가 섞임) 안전하게 멈춤
  return { last, mixed };
}

/** 설정 화면용: 파일 크기와 연도별 현황 */
export async function archiveStatus() {
  const meta = await sheetsApi.metaFull();
  const sheets = (meta.sheets || []).map((s) => ({ title: s.properties.title, cells: (s.properties.gridProperties?.rowCount || 0) * (s.properties.gridProperties?.columnCount || 0) }));
  const usedCells = sheets.reduce((a, s) => a + s.cells, 0);
  const [orderDates, logDates] = await table.rawRanges([
    `${q(SHEET.ORDERS)}!${col(SHEET.ORDERS, 'createdAt')}2:${col(SHEET.ORDERS, 'createdAt')}`,
    `${q(SHEET.LOGS)}!${col(SHEET.LOGS, 'at')}2:${col(SHEET.LOGS, 'at')}`,
  ]);
  const countBy = (rows) => { const m = new Map(); rows.forEach((r) => { const y = Number(String(r?.[0] || '').slice(0, 4)); if (y) m.set(y, (m.get(y) || 0) + 1); }); return m; };
  const orders = countBy(orderDates); const logs = countBy(logDates);
  const archived = archivedYears();
  const thisYear = new Date().getFullYear();
  const years = new Set([...orders.keys(), ...logs.keys(), ...archived.keys()]);
  state.sheetTitles.filter((t) => /^입출고기록_\d{4}$/.test(t)).forEach((t) => years.add(Number(t.slice(-4))));
  const today = dateString();
  const list = [...years].sort((a, b) => b - a).map((y) => {
    const ledger = sheets.find((s) => s.title === ledgerSheet(y));
    return {
      year: y, ledgerCells: ledger?.cells || 0, orderRows: orders.get(y) || 0, logRows: logs.get(y) || 0,
      archived: archived.get(y) || null, current: y === thisYear,
      eligible: y < thisYear && !archived.has(y) && today >= eligibleFrom(y), eligibleFrom: eligibleFrom(y),
    };
  });
  // 최근 30일 늘어난 양으로 가득 찰 때까지 남은 기간 추정
  const d30 = new Date(); d30.setDate(d30.getDate() - 30);
  const recentOrders = orderDates.filter((r) => String(r?.[0] || '') >= dateString(d30)).length;
  const perMonthCells = recentOrders * (columnsOf(SHEET.ORDERS).length + Math.round(columnsOf(ledgerSheet()).length * 1.2));
  return { usedCells, limit: CELL_LIMIT, sheets, years: list, monthsLeft: perMonthCells ? Math.floor((CELL_LIMIT - usedCells) / perMonthCells) : null };
}

/** 그해 보관 미리보기: 옮길 줄 수 */
export async function previewArchive(year) {
  const status = await archiveStatus();
  const y = status.years.find((x) => x.year === year);
  if (!y) throw new ApiError('validation', `${year}년 자료가 없습니다.`);
  if (y.archived) throw new ApiError('validation', `${year}년은 이미 보관했습니다.`);
  if (y.current) throw new ApiError('validation', '올해 자료는 보관할 수 없습니다.');
  if (!y.eligible) throw new ApiError('validation', `${year}년 자료는 ${y.eligibleFrom}부터 보관할 수 있습니다 (연초 반품·중복 출고 확인에 필요).`);
  const ledgerRows = state.sheetTitles.includes(ledgerSheet(year)) ? (await table.read(ledgerSheet(year))).length : 0;
  return { year, ledgerRows, orderRows: y.orderRows, logRows: y.logRows, freedCells: y.ledgerCells + y.orderRows * columnsOf(SHEET.ORDERS).length + y.logRows * columnsOf(SHEET.LOGS).length };
}

async function sheetIdMap(id) {
  const meta = await sheetsApi.metaFull(id);
  return new Map((meta.sheets || []).map((s) => [s.properties.title, { id: s.properties.sheetId, rows: s.properties.gridProperties?.rowCount || 0 }]));
}

/** 보관 실행. onStep(문구)으로 진행 상황을 알려 줌 */
export async function archiveYear(year, onStep = () => {}) {
  const pv = await previewArchive(year);
  const ledgerName = ledgerSheet(year);
  const step = (m) => { onStep(m); };

  // 1. 점검: 주문 상세·로그가 연도 순서대로 쌓여 있어야 위쪽 줄만 잘라낼 수 있음
  step('점검하는 중');
  const [orderDates, logDates] = await table.rawRanges([
    `${q(SHEET.ORDERS)}!${col(SHEET.ORDERS, 'createdAt')}2:${col(SHEET.ORDERS, 'createdAt')}`,
    `${q(SHEET.LOGS)}!${col(SHEET.LOGS, 'at')}2:${col(SHEET.LOGS, 'at')}`,
  ]);
  const oCut = lastRowOfYear(orderDates, year); const lCut = lastRowOfYear(logDates, year);
  if (oCut.mixed) throw new ApiError('validation', '주문 상세 시트의 날짜 순서가 섞여 있어 보관을 멈췄습니다. 시트를 손으로 정렬했는지 확인해 주세요.');
  if (lCut.mixed) throw new ApiError('validation', '시스템로그 시트의 날짜 순서가 섞여 있어 보관을 멈췄습니다.');
  const ledger = state.sheetTitles.includes(ledgerName) ? await table.read(ledgerName) : [];
  const qtySum = ledger.reduce((a, l) => a + l.qty, 0);

  // 2. 백업
  step('본 파일 백업 사본 만드는 중');
  const backup = await backupDb();

  // 3. 보관 파일 만들고 복사
  step('보관 파일 만드는 중');
  const title = `${APP.dbTitle} 보관 ${year}`;
  const created = await sheetsApi.create(title, ['안내']);
  const archiveId = created.spreadsheetId;
  await driveApi.setAppProperties(archiveId, { propelErpDb: 'archive', archiveYear: String(year) });
  await sheetsApi.batchGetFrom(archiveId, ['안내!A1']).catch(() => []);
  const src = await sheetIdMap(state.db.id);
  const copies = [[ledgerName, ledgerName], [SHEET.ORDERS, `주문상세_${year}`], [SHEET.LOGS, `시스템로그_${year}`]];
  for (const [from, to] of copies) {
    if (!src.has(from)) continue;
    step(`${from} 복사 중`);
    const res = await sheetsApi.copySheetTo(src.get(from).id, archiveId);
    await sheetsApi.structure([{ updateSheetProperties: { properties: { sheetId: res.sheetId, title: to }, fields: 'title' } }], archiveId);
  }
  // 보관 파일의 주문 상세·로그는 그해 줄만 남김 (그 아래 다음 해 줄 삭제)
  const dst = await sheetIdMap(archiveId);
  const trim = [];
  const trimAfter = (name, lastRow) => { const s = dst.get(name); if (s && s.rows > lastRow) trim.push({ deleteDimension: { range: { sheetId: s.id, dimension: 'ROWS', startIndex: lastRow, endIndex: s.rows } } }); };
  trimAfter(`주문상세_${year}`, oCut.last); trimAfter(`시스템로그_${year}`, lCut.last);
  if (trim.length) await sheetsApi.structure(trim, archiveId);
  await sheetsApi.structure([{ deleteSheet: { sheetId: dst.get('안내').id } }], archiveId).catch(() => {});

  // 4. 검증: 보관 파일을 다시 읽어 원본과 비교
  step('보관 파일 확인 중');
  const [aLedger, aOrders, aLogs] = await sheetsApi.batchGetFrom(archiveId, [
    `${q(ledgerName)}!A2:${colLetter(columnsOf(ledgerName).length)}`, `${q(`주문상세_${year}`)}!A2:A`, `${q(`시스템로그_${year}`)}!A2:A`,
  ]);
  const aRows = aLedger.map((r, i) => rowToObject(ledgerName, r, i + 2)).filter((l) => l.txnId);
  const aSum = aRows.reduce((a, l) => a + l.qty, 0);
  const aOrderN = aOrders.filter((r) => r[0]).length; const aLogN = aLogs.filter((r) => r[0]).length;
  if (aRows.length !== ledger.length || aSum !== qtySum || aOrderN !== oCut.last - 1 || aLogN !== lCut.last - 1) {
    throw new ApiError('verify', `보관 파일 확인에 실패해 본 파일은 그대로 두었습니다 (원장 ${aRows.length}/${ledger.length}줄, 수량 ${aSum}/${qtySum}, 주문 상세 ${aOrderN}/${oCut.last - 1}, 로그 ${aLogN}/${lCut.last - 1}). 보관 파일 "${title}"은 지워도 됩니다.`);
  }

  // 5~6. 이월재고 기록 + 본 파일 정리 (잠금 안)
  step('이월재고 기록하고 본 파일 정리하는 중');
  await withLock('연도별 보관', async () => {
    const carry = state.sheetTitles.includes(SHEET.CARRY) ? await table.read(SHEET.CARRY) : [];
    const prevYear = carry.reduce((m, c) => Math.max(m, c.year), 0);
    const bal = new Map();
    carry.filter((c) => c.year === prevYear).forEach((c) => bal.set(`${c.productId}|${c.warehouseId}`, c.qty));
    ledger.forEach((l) => { const k = `${l.productId}|${l.warehouseId}`; bal.set(k, (bal.get(k) || 0) + l.qty); });
    const now = nowString();
    const rows = [...bal.entries()].filter(([, v]) => v !== 0).map(([k, v]) => { const [productId, warehouseId] = k.split('|'); return { year, productId, warehouseId, qty: v, createdAt: now, createdBy: who() }; });
    for (let i = 0; i < rows.length; i += 500) await table.append(SHEET.CARRY, rows.slice(i, i + 500));
    // 보관 위치 기록 (먼저 기록해야 원장 시트를 지운 뒤에도 조회 가능)
    const url = created.spreadsheetUrl || `https://docs.google.com/spreadsheets/d/${archiveId}`;
    await table.append(SHEET.SETTINGS, [{ key: `보관파일_${year}`, value: `${archiveId}|${url}|${title}|${now}`, description: `${year}년 원장·주문 상세·로그 보관 파일 (수정 금지)` }]);
    // 본 파일 정리: 행 삭제는 아래쪽부터(로그 → 주문 상세), 마지막에 원장 시트
    const cur = await sheetIdMap(state.db.id);
    const reqs = [];
    if (lCut.last > 1) reqs.push({ deleteDimension: { range: { sheetId: cur.get(SHEET.LOGS).id, dimension: 'ROWS', startIndex: 1, endIndex: lCut.last } } });
    if (oCut.last > 1) reqs.push({ deleteDimension: { range: { sheetId: cur.get(SHEET.ORDERS).id, dimension: 'ROWS', startIndex: 1, endIndex: oCut.last } } });
    if (cur.has(ledgerName)) reqs.push({ deleteSheet: { sheetId: cur.get(ledgerName).id } });
    await sheetsApi.structure(reqs);
    // 주문 상세 마지막 행 번호 조정
    const settings = await table.read(SHEET.SETTINGS);
    const lr = settings.find((x) => x.key === '주문상세마지막행');
    if (lr && Number(lr.value) > 1) await table.writeRow(SHEET.SETTINGS, lr._row, { ...lr, value: String(Math.max(1, Number(lr.value) - (oCut.last - 1))) });
  });

  state.sheetTitles = state.sheetTitles.filter((t) => t !== ledgerName);
  state.ledger.delete(ledgerName);
  state.orderCache = null;
  await loadAll();
  notifyStateChange();
  await writeLog('시스템', 'DB', archiveId, `${year}년 보관: 원장 ${ledger.length}줄, 주문 상세 ${oCut.last - 1}줄, 로그 ${lCut.last - 1}줄 → ${title} (백업 ${backup?.name || ''})`);
  return { archiveId, title, ledgerRows: ledger.length, orderRows: oCut.last - 1, logRows: lCut.last - 1, freedCells: pv.freedCells, backup };
}

/** 보관 파일을 구글 시트에서 열 주소 */
export const archiveUrl = (a) => a.url || `https://docs.google.com/spreadsheets/d/${a.id}`;
export { GOOGLE };
