// 기록 초기화: 시험 운영 기록을 지우고 실제 사용을 새로 시작할 때 씁니다.
// 지우는 것: 거래기록(원장, 모든 연도), 현재재고, 재고조정기록, 주문상세, 반품교환, 검수, 수리·수리부품, 대여, 자산관리·자산상태이력, 이월재고
// 남기는 것: 제품마스터, 제품사전, 창고마스터, 코드마스터(상호 포함), 사용자, SYS_설정(번호는 이어서 발급),
//           대여장비(장비 목록)와 대여장비이력(가격·상태 변경 내역), 시스템로그(초기화 기록도 여기에 남음)
//
// 순서 (중간에 실패하면 멈춤, 백업 사본이 남아 있음):
//   1. 미리보기: 시트마다 지울 줄 수
//   2. 본 파일 전체 백업 사본 (실패하면 아무것도 지우지 않음)
//   3. 잠금 안에서: 지난 연도 원장 시트 삭제, 나머지 시트는 머리글만 남기고 줄 삭제,
//      빠른 조회용 위치(원장마지막행·주문상세마지막행) 비우기, 보관 파일 연결 해제
//   4. 다시 읽어 모든 시트가 비었는지 확인
import { SHEET, ledgerSheet, isLedgerSheet } from '../core/schema.js';
import { state, notifyStateChange } from '../core/state.js';
import { table, withLock, sheetsApi, ApiError } from './api.js';
import { writeLog, backupDb, loadAll, ensureLedgerSheet } from './dbService.js';
import { nowString } from '../utils/formatter.js';

/** 지우는 시트 (원장 시트는 따로) — 화면 표시 이름과 함께 */
export const CLEAR_SHEETS = [
  [SHEET.STOCK, '현재재고'],
  [SHEET.ADJUSTMENTS, '재고조정 기록'],
  [SHEET.ORDERS, '주문 상세'],
  [SHEET.RMA, '반품/교환'],
  [SHEET.INSPECTIONS, '검수'],
  [SHEET.RMA_FREIGHT, '반품 배송비'],
  [SHEET.REPAIRS, '수리'],
  [SHEET.REPAIR_PARTS, '수리 부품'],
  [SHEET.RENTALS, '대여 기록'],
  [SHEET.ASSETS, '자산'],
  [SHEET.ASSET_HISTORY, '자산 이력'],
  [SHEET.CARRY, '이월재고'],
];
/** 남기는 시트 (미리보기에 줄 수만 보여 줌) */
export const KEEP_SHEETS = [
  [SHEET.PRODUCTS, '제품'], [SHEET.DICTIONARY, '제품사전'], [SHEET.WAREHOUSES, '창고'],
  [SHEET.RENTAL_ITEMS, '대여 장비 목록'], [SHEET.RENTAL_ITEM_LOG, '대여 장비 변경 내역'],
];
/** 비워야 하는 빠른 조회용 위치 (지운 줄을 가리키면 안 됨) */
const POINTER_KEYS = ['원장마지막행', '주문상세마지막행'];
export const CONFIRM_WORD = '기록 초기화';

const ledgerNames = () => state.sheetTitles.filter(isLedgerSheet).sort();

/** 시트마다 데이터 줄 수 (첫 열이 빈 줄은 세지 않음) */
async function countRows(names) {
  const have = names.filter((n) => state.sheetTitles.includes(n));
  const cols = await table.rawRanges(have.map((n) => `${table.quote(n)}!A2:A`));
  const m = new Map(names.map((n) => [n, 0]));
  have.forEach((n, i) => m.set(n, cols[i].filter((r) => String(r?.[0] ?? '') !== '').length));
  return m;
}

/** 미리보기: 지울 것·남길 것의 줄 수, 보관 파일 연결 */
export async function previewReset() {
  const ledgers = ledgerNames();
  const counts = await countRows([...ledgers, ...CLEAR_SHEETS.map(([n]) => n), ...KEEP_SHEETS.map(([n]) => n)]);
  const archives = state.settings.filter((x) => /^보관파일_\d{4}$/.test(x.key) && x.value)
    .map((x) => ({ year: Number(x.key.slice(-4)), title: String(x.value).split('|')[2] || '' }));
  return {
    ledgers: ledgers.map((n) => ({ sheet: n, rows: counts.get(n) })),
    ledgerRows: ledgers.reduce((a, n) => a + counts.get(n), 0),
    clear: CLEAR_SHEETS.map(([sheet, label]) => ({ sheet, label, rows: counts.get(sheet) })),
    keep: KEEP_SHEETS.map(([sheet, label]) => ({ sheet, label, rows: counts.get(sheet) })),
    archives,
  };
}

/**
 * 초기화 실행. confirmWord 는 화면에서 직원이 직접 입력한 글자 (실수 방지).
 * onStep(문구)으로 진행 상황을 알려 줌.
 */
export async function resetRecords(confirmWord, onStep = () => {}) {
  if (String(confirmWord || '').trim() !== CONFIRM_WORD) {
    throw new ApiError('validation', `확인 칸에 "${CONFIRM_WORD}"를 정확히 입력해 주세요.`);
  }
  const before = await previewReset();

  // 1. 백업 (실패하면 여기서 멈춤: 아무것도 지우지 않음)
  onStep('본 파일 백업 사본 만드는 중');
  const backup = await backupDb();

  // 2. 잠금 안에서 정리 (다른 직원의 입출고와 겹치지 않게)
  onStep('기록 지우는 중');
  const thisLedger = ledgerSheet();
  await ensureLedgerSheet(new Date().getFullYear()); // 올해 원장 시트는 머리글만 남겨 둠
  await withLock('기록 초기화', async () => {
    const meta = await sheetsApi.metaFull();
    const info = new Map((meta.sheets || []).map((s) => [s.properties.title, { id: s.properties.sheetId, rows: s.properties.gridProperties?.rowCount || 0 }]));
    const reqs = [];
    // 지난 연도 원장 시트는 통째로 삭제 (올해 시트만 남김)
    ledgerNames().filter((n) => n !== thisLedger && info.has(n)).forEach((n) => reqs.push({ deleteSheet: { sheetId: info.get(n).id } }));
    // 나머지는 머리글(1행)과 빈 2행만 남김: 구글 시트는 고정 행 밖의 모든 행을 지우는 것을 허용하지 않으므로
    // 3행부터 삭제하고, 2행은 값만 지움
    [thisLedger, ...CLEAR_SHEETS.map(([n]) => n)].filter((n) => info.has(n)).forEach((n) => {
      const { id, rows } = info.get(n);
      if (rows > 2) reqs.push({ deleteDimension: { range: { sheetId: id, dimension: 'ROWS', startIndex: 2, endIndex: rows } } });
      if (rows >= 2) reqs.push({ updateCells: { range: { sheetId: id, startRowIndex: 1, endRowIndex: 2 }, fields: 'userEnteredValue' } });
    });
    if (reqs.length) await sheetsApi.structure(reqs);

    // 설정: 빠른 조회 위치 비우기, 보관 파일 연결 해제 (보관 파일 자체는 드라이브에 그대로)
    const settings = await table.read(SHEET.SETTINGS);
    const now = nowString();
    const writes = [];
    settings.forEach((x) => {
      if (POINTER_KEYS.includes(x.key) && x.value) writes.push({ ...x, value: '' });
      if (/^보관파일_\d{4}$/.test(x.key) && x.value) {
        const title = String(x.value).split('|')[2] || '';
        writes.push({ ...x, value: '', description: `기록 초기화(${now})로 연결 해제. 보관 파일 "${title}"은 드라이브에 그대로 있음` });
      }
    });
    if (writes.length) await table.writeRows(SHEET.SETTINGS, writes);
  });

  // 3. 메모리 상태 비우고 다시 읽기
  state.sheetTitles = state.sheetTitles.filter((t) => !isLedgerSheet(t) || t === thisLedger);
  state.ledger.clear();
  state.archiveCache = null;
  state.draft = null;
  await loadAll(); // 주문·반품·검수·대여·자산 보관본도 여기서 비워짐

  // 4. 확인: 다시 읽어 모두 비었는지
  onStep('지워졌는지 확인하는 중');
  const after = await previewReset();
  const left = [...after.ledgers.map((l) => [l.sheet, l.rows]), ...after.clear.map((c) => [c.label, c.rows])].filter(([, n]) => n > 0);
  const summary = `거래기록 ${before.ledgerRows}줄, ${before.clear.filter((c) => c.rows).map((c) => `${c.label} ${c.rows}줄`).join(', ') || '그 밖의 기록 없음'}`;
  await writeLog('시스템', 'DB', state.db?.id, `기록 초기화: ${summary} 삭제 (백업 ${backup?.name || ''})${left.length ? ` · 남은 줄: ${left.map(([n, c]) => `${n} ${c}`).join(', ')}` : ''}`);
  notifyStateChange();
  if (left.length) {
    throw new ApiError('verify', `일부 줄이 지워지지 않았습니다 (${left.map(([n, c]) => `${n} ${c}줄`).join(', ')}). 다시 한 번 실행하거나 백업 사본 "${backup?.name || ''}"을 확인해 주세요.`);
  }
  return { before, backup };
}
