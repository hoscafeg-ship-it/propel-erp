// 할 일 목록: "반품 입고 대기 3건" 같은 숫자 대신, 손댈 물건을 한 건씩 (누르면 그 물건 카드에서 바로 처리)
// 물건 추적과 같은 기록(반품·검수·수리·대여)을 쓰므로 숫자가 서로 어긋나지 않음
import { dateString } from '../utils/formatter.js';
import { loadUnits, productOf, daysSince } from './unitService.js';
import { isPreShipped } from './rmaService.js';
import { stageOf, OPEN as REPAIR_OPEN } from './repairService.js';
import { compPhotosOf } from './compensationService.js';
import { lastContact } from './contactService.js';
const contacted = (t) => { const d = lastContact(t); return d ? ` · 마지막 연락 ${d.slice(5)}` : ' · 연락 기록 없음'; };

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
    const p = productOf(u);
    const base = { id: u.id, phase: u.phase, kind: u.kind, model: p?.groupId || u.item?.model || u.title || '', days: daysSince(u.last) };
    // 택배사 보상 (물건 단계와 따로): 신고 기한 · 서류 제출
    const c = u.comp;
    if (c?.target && u.rma?.status !== '취소') {
      const who0 = u.rma?.receiver || '';
      if (!c.status && c.due) {
        const left = c.due.left;
        out.push({ ...base, level: left <= 3 ? 'danger' : 'warn', label: left < 0 ? '택배사 보상 신고 기한 지남' : `택배사 보상 신청 (D-${left})`, who: who0, sub: `기한 ${c.due.due} (${c.due.basis} + 14일) · 신청 전에는 수리·폐기 보류${compPhotosOf(u.rma).length ? '' : ' · 사진 없음'}`, days: Math.max(0, -left) });
      } else if (c.status === '신청' && ['ready', 'done', 'repair'].includes(u.phase) && !u.repairs.some((x) => x.status === '진행')) {
        out.push({ ...base, level: 'warn', label: '보상 서류 제출', who: who0, sub: `수리비가 정해졌습니다 · 청구 금액을 넣어 서류 제출${compPhotosOf(u.rma).length ? '' : ' · 사진 없음'}`, days: daysSince(u.rma.compAppliedDate) });
      }
    }
    if (u.phase === 'done' || u.phase === 'ready') return;
    if (u.phase === 'rented') {
      const r = u.rentals.find((x) => x.status === '대여중');
      if (!r?.dueDate) return;
      if (r.dueDate < today) out.push({ ...base, level: 'danger', label: '반납 지남 · 고객 연락', who: r.renter || '', sub: `반납 예정 ${r.dueDate} · ${dayGap(r.dueDate, today)}일 지남${contacted(r.memo)}`, days: dayGap(r.dueDate, today) });
      else if (r.dueDate <= tomorrow) out.push({ ...base, level: 'info', label: r.dueDate === today ? '오늘 반납 예정' : '내일 반납 예정', who: r.renter || '', sub: `반납 예정 ${r.dueDate}`, days: 0 });
      return;
    }
    const who = u.rma?.receiver || '';
    if (u.phase === 'pickup') {
      const pre = u.rma && isPreShipped(u.rma);
      out.push({ ...base, level: pre ? 'danger' : 'warn', label: pre ? '교환품 먼저 보냄 · 회수 독촉' : '회수·입고 대기', who, sub: `${u.status}${base.days ? ` · ${base.days}일째` : ''}${pre ? contacted(u.rma?.progress) : ''}` });
      return;
    }
    if (u.phase === 'inspect') {
      const q = u.insps.find((x) => x.status === '대기');
      out.push({ ...base, level: 'warn', label: '검수 대기', who, sub: `${q?.symptom || '상태 확인'}${base.days ? ` · ${base.days}일째` : ''}` });
      return;
    }
    if (u.phase === 'repair' || u.phase === 'repairwait') {
      const s = u.repairs.find((x) => REPAIR_OPEN.includes(x.status));
      const st = s ? stageOf(s) : null;
      // 보상 신청 전이라 막힌 수리는 위의 "택배사 보상 신청" 한 줄로 충분
      if (u.comp?.hold && st && st.key === 3) return;
      const level = st && (st.late || st.key === 1) ? 'danger' : 'warn';
      const label = !st ? u.status : st.key === 3 && st.arrived ? '부품 도착 · 수리 시작' : st.key === 4 ? '수리 완료 · 판매 등록' : st.label;
      out.push({ ...base, level, label, who, sub: `${s?.symptom || ''}${base.days ? `${s?.symptom ? ' · ' : ''}${base.days}일째` : ''}` });
    }
  });
  // 같은 물건은 한 줄로: 지금 먼저 할 일(급한 것)을 앞에, 나머지는 "이어서"로
  const one = new Map();
  out.forEach((it) => {
    const m = one.get(it.id);
    if (!m) { one.set(it.id, it); return; }
    const [first, then] = RANK[it.level] < RANK[m.level] ? [it, m] : [m, it];
    one.set(it.id, { ...first, then: [...(first.then || []), then.label, ...(then.then || [])], sub: `${first.sub}${first.sub ? ' · ' : ''}이어서: ${then.label}`, days: Math.max(first.days || 0, then.days || 0) });
  });
  return [...one.values()].sort((a, b) => RANK[a.level] - RANK[b.level] || b.days - a.days || String(a.id).localeCompare(String(b.id)));
}

export const countByLevel = (items) => Object.fromEntries(LEVELS.map(([k]) => [k, items.filter((x) => x.level === k).length]));
