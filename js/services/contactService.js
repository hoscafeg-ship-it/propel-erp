// 고객 연락 기록 · 반납일 연장 — 오늘 할 일의 "급함"(반납 지남·교환품 회수 대기)에서 바로 할 수 있게
// 시트 구조는 그대로: 대여는 "메모", 반품·교환은 "처리진행" 칸 끝에 "2026-12-12 연락함: …" 한 줄을 덧붙임
import { SHEET } from '../core/schema.js';
import { state, notifyStateChange } from '../core/state.js';
import { table, withLock, ApiError } from './api.js';
import { writeLog } from './dbService.js';
import { nowString, dateString } from '../utils/formatter.js';

const who = () => state.user?.email || '';
const add = (old, line) => [old, line].filter(Boolean).join(' / ').slice(-500); // 칸이 넘치면 오래된 앞부분부터 잘림

/** 마지막 연락 날짜 (없으면 '') */
export function lastContact(text) {
  const m = [...String(text || '').matchAll(/(\d{4}-\d{2}-\d{2}) 연락함/g)];
  return m.length ? m[m.length - 1][1] : '';
}
/** 이 물건의 연락 대상: { name, phone, text(연락 기록이 있는 칸), kind } — 대여 중이면 대여자, 아니면 반품 고객 */
export function contactOf(u) {
  const rent = u.rentals?.find((x) => x.status === '대여중');
  if (rent) return { kind: 'rental', name: rent.renter, phone: rent.mobile, text: rent.memo, ref: rent };
  if (u.rma) return { kind: 'rma', name: u.rma.receiver, phone: u.rma.mobile, text: u.rma.progress, ref: u.rma };
  return null;
}

/** 연락함 기록. note 예) "통화 · 금요일까지 보내기로" */
export async function logContact(u, note) {
  const c = contactOf(u);
  if (!c) throw new ApiError('validation', '연락할 고객 정보가 없는 물건입니다.');
  const text = String(note || '').trim();
  if (!text) throw new ApiError('validation', '무슨 얘기를 했는지 한 줄 적어 주세요 (예: 통화 · 금요일까지 보내기로).');
  const line = `${dateString()} 연락함: ${text.slice(0, 120)}`;
  const sheet = c.kind === 'rental' ? SHEET.RENTALS : SHEET.RMA;
  const col = c.kind === 'rental' ? 'memo' : 'progress';
  // 메모 한 줄 덧붙이기라 다른 사람이 그사이 바꿨어도 최신 행에 붙임
  const saved = await withLock('연락 기록', async () => {
    const cur = (await table.read(sheet)).find((x) => x.id === c.ref.id);
    if (!cur) throw new ApiError('validation', '기록을 찾을 수 없습니다. 새로고침해 주세요.');
    const next = { ...cur, [col]: add(cur[col], line), updatedAt: nowString(), updatedBy: who(), version: (cur.version || 0) + 1 };
    await table.writeRow(sheet, cur._row, next);
    return next;
  });
  if (c.kind === 'rental' && state.rentals) state.rentals = state.rentals.map((x) => (x.id === saved.id ? saved : x));
  if (c.kind === 'rma' && state.rma) state.rma = state.rma.map((x) => (x.id === saved.id ? saved : x));
  notifyStateChange();
  await writeLog(c.kind === 'rental' ? '대여' : '반품교환', c.kind === 'rental' ? '대여' : '반품교환', saved.id, line);
  return saved;
}

/** 반납일 연장 (고객과 통화해서 미룬 경우). 이유는 메모에 남김 */
export async function extendRental(rental, dueDate, reason = '') {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(dueDate || ''))) throw new ApiError('validation', '새 반납 예정일을 골라 주세요.');
  if (dueDate < dateString()) throw new ApiError('validation', '새 반납 예정일은 오늘이나 그 뒤여야 합니다.');
  const saved = await withLock('반납일 연장', async () => {
    const cur = (await table.read(SHEET.RENTALS)).find((x) => x.id === rental.id);
    if (!cur || cur.status !== '대여중') throw new ApiError('validation', '대여 중인 건만 반납일을 바꿀 수 있습니다.');
    if (dueDate <= cur.dueDate) throw new ApiError('validation', `지금 반납 예정일(${cur.dueDate})보다 뒤로 골라 주세요.`);
    const line = `${dateString()} 연락함: 반납일 ${cur.dueDate} → ${dueDate}${reason ? ` (${String(reason).trim().slice(0, 80)})` : ''}`;
    const next = { ...cur, dueDate, memo: add(cur.memo, line), updatedAt: nowString(), updatedBy: who(), version: (cur.version || 0) + 1 };
    await table.writeRow(SHEET.RENTALS, cur._row, next);
    return next;
  });
  if (state.rentals) state.rentals = state.rentals.map((x) => (x.id === saved.id ? saved : x));
  notifyStateChange();
  await writeLog('대여', '대여', saved.id, `반납일 연장 → ${dueDate}${reason ? ` · ${reason}` : ''}`);
  return saved;
}
