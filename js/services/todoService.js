// 할 일 목록: "반품 입고 대기 3건" 같은 숫자 대신, 손댈 물건을 한 건씩 (누르면 그 물건 카드에서 바로 처리)
// 물건 추적과 같은 기록(반품·검수·수리·대여)을 쓰므로 숫자가 서로 어긋나지 않음
import { dateString } from '../utils/formatter.js';
import { loadUnits, productOf, daysSince } from './unitService.js';
import { isPreShipped } from './rmaService.js';
import { stageOf, OPEN as REPAIR_OPEN } from './repairService.js';

export const LEVELS = [['danger', '급함'], ['warn', '처리 대기'], ['info', '참고']];
const RANK = { danger: 0, warn: 1, info: 2 };

const addDays = (n) => { const d = new Date(); d.setDate(d.getDate() + n); return dateString(d); };
const dayGap = (a, b) => Math.round((new Date(`${b}T00:00:00`) - new Date(`${a}T00:00:00`)) / 864e5);

/**
 * 손댈 물건 목록: [{ level, label, id, model, who, sub, days, phase }]
 * level: danger(늦음) · warn(오늘 처리) · info(곧 할 일)
 */
export async function workItems({ force = false } = {}) {
  const { units } = await loadUnits(force);
  const today = dateString();
  const tomorrow = addDays(1);
  const out = [];
  units.forEach((u) => {
    if (u.phase === 'done' || u.phase === 'ready') return;
    const p = productOf(u);
    const base = { id: u.id, phase: u.phase, kind: u.kind, model: p?.groupId || u.item?.model || u.title || '', days: daysSince(u.last) };
    if (u.phase === 'rented') {
      const r = u.rentals.find((x) => x.status === '대여중');
      if (!r?.dueDate) return;
      if (r.dueDate < today) out.push({ ...base, level: 'danger', label: '반납 지남', who: r.renter || '', sub: `반납 예정 ${r.dueDate} · ${dayGap(r.dueDate, today)}일 지남`, days: dayGap(r.dueDate, today) });
      else if (r.dueDate <= tomorrow) out.push({ ...base, level: 'info', label: r.dueDate === today ? '오늘 반납 예정' : '내일 반납 예정', who: r.renter || '', sub: `반납 예정 ${r.dueDate}`, days: 0 });
      return;
    }
    const who = u.rma?.receiver || '';
    if (u.phase === 'pickup') {
      const pre = u.rma && isPreShipped(u.rma);
      out.push({ ...base, level: pre ? 'danger' : 'warn', label: pre ? '교환품 먼저 보냄 · 회수 대기' : '회수·입고 대기', who, sub: `${u.status}${base.days ? ` · ${base.days}일째` : ''}` });
      return;
    }
    if (u.phase === 'inspect') {
      const q = u.insps.find((x) => x.status === '대기');
      out.push({ ...base, level: 'warn', label: '검수 대기', who, sub: `${q?.symptom || '상태 확인'}${base.days ? ` · ${base.days}일째` : ''}` });
      return;
    }
    if (u.phase === 'repair') {
      const s = u.repairs.find((x) => REPAIR_OPEN.includes(x.status));
      const st = s ? stageOf(s) : null;
      const level = st && (st.late || st.key === 1) ? 'danger' : 'warn';
      out.push({ ...base, level, label: st ? `수리 · ${st.label}` : u.status, who, sub: `${s?.symptom || ''}${base.days ? `${s?.symptom ? ' · ' : ''}${base.days}일째` : ''}` });
    }
  });
  return out.sort((a, b) => RANK[a.level] - RANK[b.level] || b.days - a.days || String(a.id).localeCompare(String(b.id)));
}

export const countByLevel = (items) => Object.fromEntries(LEVELS.map(([k]) => [k, items.filter((x) => x.level === k).length]));
