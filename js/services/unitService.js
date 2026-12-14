// 물건 추적: 라벨 하나 = 물건 하나 = 이력 하나
// 반품·교환(R) → 검수(Q) → 수리(S) → 리퍼·자산(A), 대여 장비(품목코드) → 대여(L)·검수·수리 를
// 이미 기록에 들어 있는 연결(원천번호·검수ID·결과자산ID)로 이어 붙여 "한 물건의 흐름"으로 보여 줍니다.
// 시트를 새로 만들거나 바꾸지 않습니다. 어떤 번호(R/Q/S/A/L/품목코드)를 찍어도 같은 물건으로 찾아갑니다.
import { state } from '../core/state.js';
import { loadRma, loadInspections } from './rmaService.js';
import { loadRepairs, stageOf, resultLabel as repairResultLabel, OPEN as REPAIR_OPEN } from './repairService.js';
import { compInfo, compHold, compStatusLabel, COMP_RESULTS } from './compensationService.js';
import { loadAssets, assetHistory } from './assetService.js';
import { loadRentals, loadRentalItems, itemHistory } from './rentalService.js';
import { codeName } from './dbService.js';
import { dateString } from '../utils/formatter.js';
import { table } from './api.js';
import { SHEET } from '../core/schema.js';

/** 진행 단계 (보드의 칸). done 은 끝난 물건 */
export const PHASES = [
  ['pickup', '회수·입고 대기', '고객에게서 돌아오는 중'],
  ['inspect', '검수 대기', '상태를 보고 판정할 물건'],
  ['repairwait', '수리 대기', '진단·부품 도착·보상 신청 기다림'],
  ['repair', '수리 진행', '고치는 중 · 판매 등록 대기'],
  ['ready', '판매·대여 가능', '리퍼·중고 보유, 대여 대기 장비'],
  ['rented', '대여 중', '고객에게 나가 있는 장비'],
  ['done', '끝남', '재고 복귀·판매·폐기·취소'],
];
export const phaseLabel = (k) => PHASES.find((p) => p[0] === k)?.[1] || k;

const INSP_LABEL = { 정상: '정상', REPAIR: '수리로 보냄', REFURB: '리퍼 → 자산', MISSING_PART: '부품 빠짐 → 자산', ETC: '기타 → 자산', DISPOSED: '폐기', 수리필요: '수리 필요', 폐기: '폐기', 택배사인계: '택배사 인계' };
/** 수리 건 → 보드 칸 (수리 대기 / 수리 진행)과 상태 글. hold = 파손 보상 신청 전 */
function repairPhase(s, hold) {
  const st = stageOf(s);
  if (hold && st.key !== 4) return { phase: 'repairwait', status: st.key === 3 ? '수리 대기 · 택배사 보상 신청 먼저 (수리·폐기 보류)' : `${st.label} · 보상 신청 전` };
  return { phase: st.wait ? 'repairwait' : 'repair', status: st.label, late: !!st.late };
}
const splitIds = (v) => String(v || '').split(',').map((x) => x.trim()).filter(Boolean);
const day = (v) => String(v || '').slice(0, 10);

let cache = null; // { at, units: [], index: Map<번호, unit> }

/** 필요한 기록을 읽음. force = 시트에서 새로 읽기 (다른 사람이 바꾼 것 반영) */
const srcNow = () => [state.rma, state.inspections, state.repairs, state.assets, state.rentals, state.rentalItems];
export async function loadUnits(force = false) {
  // 이 화면에서 기록을 바꿨으면(반품 접수·검수 등 → 그 목록이 새 배열로 바뀜) 시트를 다시 읽지 않고 다시 묶음
  if (cache && !force && srcNow().every((x, i) => x === cache.src[i])) return cache;
  const keepAt = cache && !force ? cache.at : null;
  let rma; let insps; let repairs; let assets; let rentals; let items;
  if (force) {
    // 새로 읽을 때는 7개 시트를 한 번의 요청으로 (자동 새로고침이 가볍도록)
    let parts;
    [rma, insps, repairs, parts, assets, rentals, items] = await table.readMany([SHEET.RMA, SHEET.INSPECTIONS, SHEET.REPAIRS, SHEET.REPAIR_PARTS, SHEET.ASSETS, SHEET.RENTALS, SHEET.RENTAL_ITEMS]);
    Object.assign(state, { rma, inspections: insps, repairs, repairParts: parts, assets, rentals, rentalItems: items });
  } else {
    [rma, insps, repairs, assets, rentals, items] = await Promise.all([loadRma(), loadInspections(), loadRepairs(), loadAssets(), loadRentals(), loadRentalItems()]);
  }
  cache = build({ rma, insps, repairs: repairs || [], assets: assets || [], rentals, items });
  cache.at = keepAt || new Date(); // 다시 묶기만 했으면 "몇 초 전 기준"은 마지막으로 시트를 읽은 때
  cache.src = srcNow();
  return cache;
}
export const unitsLoadedAt = () => cache?.at || null;

function build({ rma, insps, repairs, assets, rentals, items }) {
  const units = [];
  const index = new Map();
  const usedAsset = new Set();
  const assetById = new Map(assets.map((a) => [a.id, a]));
  const reg = (u, ...ids) => ids.flat().filter(Boolean).forEach((id) => index.set(String(id).toUpperCase(), u));

  // 1. 반품·교환·AS: 접수번호가 라벨 번호
  rma.forEach((r) => {
    const qs = insps.filter((q) => q.sourceType === '반품교환' && q.sourceId === r.id);
    const ss = repairs.filter((s) => qs.some((q) => q.id === s.inspectionId) || (s.sourceType === '반품교환' && s.sourceId === r.id));
    const as = [...new Set([...qs.flatMap((q) => splitIds(q.resultAssetId)), ...ss.flatMap((s) => splitIds(s.resultAssetId))])].map((id) => assetById.get(id)).filter(Boolean);
    as.forEach((a) => usedAsset.add(a.id));
    const u = { id: r.id, kind: r.type === 'AS' ? 'AS' : r.type || '반품', productId: r.productId, title: r.productName, rma: r, insps: qs, repairs: ss, assets: as, rentals: [], item: null, comp: compInfo(r) };
    units.push(u); reg(u, r.id, qs.map((q) => q.id), ss.map((s) => s.id), as.map((a) => a.id));
  });
  // 2. 대여 장비: 품목코드가 라벨 번호
  items.forEach((it) => {
    const rs = rentals.filter((x) => x.itemCode === it.code);
    const qs = insps.filter((q) => q.sourceType === '대여' && q.assetId === it.code);
    const ss = repairs.filter((s) => s.itemCode === it.code || qs.some((q) => q.id === s.inspectionId));
    const as = it.closeAssetId && assetById.get(it.closeAssetId) ? [assetById.get(it.closeAssetId)] : [];
    as.forEach((a) => usedAsset.add(a.id));
    const u = { id: it.code, kind: '대여', productId: it.productId || as[0]?.productId || '', title: [it.item, it.model].filter(Boolean).join(' '), rma: null, insps: qs, repairs: ss, assets: as, rentals: rs, item: it, comp: null };
    units.push(u); reg(u, it.code, rs.map((x) => x.id), qs.map((q) => q.id), ss.map((s) => s.id), as.map((a) => a.id));
  });
  // 3. 반품에서 오지 않은 리퍼·중고·전시 자산: 자산번호가 라벨 번호
  // 되돌리기로 취소된 자산(판정 취소·판매 등록 취소 등)은 따로 떨어진 물건으로 보이지 않게
  assets.filter((a) => !usedAsset.has(a.id) && !(a.state === '종료' && /취소/.test(a.closeReason || ''))).forEach((a) => {
    const u = { id: a.id, kind: codeName('ASSET_STATUS', a.status) || '자산', productId: a.productId, title: '', rma: null, insps: [], repairs: [], assets: [a], rentals: [], item: null, comp: null };
    units.push(u); reg(u, a.id);
  });
  units.forEach((u) => { Object.assign(u, statusOf(u)); u.events = eventsOf(u); u.last = u.events.length ? u.events[u.events.length - 1].at : ''; });
  return { units, index };
}

/** 지금 상태: { phase, status, next: [{ label, href }] } — 가장 뒤 단계부터 봄 */
function statusOf(u) {
  const openRepair = u.repairs.find((s) => REPAIR_OPEN.includes(s.status));
  const waitInsp = u.insps.find((q) => q.status === '대기');
  const liveAsset = u.assets.find((a) => a.state !== '종료');
  if (u.kind === '대여') {
    const it = u.item; const active = u.rentals.find((x) => x.status === '대여중');
    if (it.closeAssetId) {
      const a = u.assets[0];
      if (a && a.state !== '종료') return { phase: 'ready', status: `${codeName('ASSET_STATUS', a.status)} 보유 (대여 장비에서) · ${whName(a.warehouseId)}`, next: [{ label: '판매·이동', href: `#/assets?open=${a.id}` }] };
      return { phase: 'done', status: `자산 ${it.closeAssetId} ${a?.closeReason || '종료'}`, next: [] };
    }
    if (it.condition === '폐기' || it.active === 'N') return { phase: 'done', status: '폐기·사용 중지', next: [] };
    if (active) { const late = active.dueDate && active.dueDate < dateString(); return { phase: 'rented', status: late ? `반납 지남 (예정 ${active.dueDate})` : `대여 중 · ${active.renter || ''} (반납 ${active.dueDate || '-'})`, late, next: [{ label: '반납 처리', href: '#/rentals' }] }; }
    if (waitInsp) return { phase: 'inspect', status: `검수 대기 · ${waitInsp.symptom || ''}`, next: [{ label: '검수 판정', href: `#/inspections?open=${waitInsp.id}` }] };
    if (openRepair) return { ...repairPhase(openRepair, false), next: [{ label: '수리 화면', href: `#/repairs?open=${openRepair.id}` }] };
    if (['고장', '수리필요'].includes(it.condition)) return { phase: 'repairwait', status: `${it.condition} (수리 건 없음)`, next: [{ label: '대여 장비 보기', href: '#/rentals' }] };
    return { phase: 'ready', status: '대여 가능', next: [{ label: '대여 등록', href: '#/rentals' }] };
  }
  if (liveAsset) return { phase: 'ready', status: `${codeName('ASSET_STATUS', liveAsset.status)} 보유 · ${whName(liveAsset.warehouseId)}`, next: [{ label: '판매·이동', href: `#/assets?open=${liveAsset.id}` }] };
  if (openRepair) return { ...repairPhase(openRepair, compHold(u.rma)), next: [{ label: '수리 화면', href: `#/repairs?open=${openRepair.id}` }] };
  if (waitInsp) return { phase: 'inspect', status: `검수 대기 · ${waitInsp.symptom || ''}`, next: [{ label: '검수 판정', href: `#/inspections?open=${waitInsp.id}` }] };
  if (u.rma) {
    const r = u.rma;
    if (['입고대기', '보상신청'].includes(r.status) && !r.arrivedDate && r.status !== '취소') return { phase: 'pickup', status: `회수·입고 대기${r.pickupDate ? ` · 회수 요청 ${r.pickupDate}` : ''}`, next: [{ label: '입고 처리', href: `#/returns?open=${r.id}` }] };
    if (r.status === '입고완료' && r.condition === '정상') return { phase: 'done', status: `정상 입고 → ${whName(r.receivedWarehouseId)} 재고`, next: [{ label: '반품 건 보기', href: `#/returns?open=${r.id}` }] };
    // 불량 입고 뒤 끝난 건은 마지막 처리(수리 판매 등록·자산 종료·검수 판정)를 보여 줌
    const endAsset = u.assets.find((a) => a.state === '종료');
    if (endAsset) return { phase: 'done', status: `자산 종료 · ${endAsset.closeReason || ''}`, next: [] };
    const doneRepair = u.repairs.filter((s) => s.status !== '취소').pop();
    if (doneRepair) return { phase: 'done', status: `수리 끝 · ${repairResultLabel(doneRepair.result)}`, next: [] };
    const doneInsp = u.insps.filter((q) => q.status === '완료').pop();
    if (doneInsp) return { phase: 'done', status: `검수 끝 · ${INSP_LABEL[doneInsp.result] || doneInsp.result}`, next: [] };
    if (r.status === '입고완료') return { phase: 'done', status: '입고 완료', next: [{ label: '반품 건 보기', href: `#/returns?open=${r.id}` }] };
    return { phase: 'done', status: { 처리완료: '끝남 · 반품 처리 완료', 취소: '끝남 · 접수 취소', 입고대기: '회수·입고 대기' }[r.status] || r.status, next: [{ label: '반품 건 보기', href: `#/returns?open=${r.id}` }] };
  }
  const a = u.assets[0];
  return { phase: 'done', status: `종료 · ${a?.closeReason || ''}`, next: a ? [{ label: '자산 보기', href: `#/assets?open=${a.id}` }] : [] };
}

const whName = (id) => state.warehouses.find((w) => w.id === id)?.name || '';

/** 시간순 이력 (기록에 있는 날짜만으로). 자산 상세 이력·대여 장비 변경 이력은 detailEvents 에서 더함 */
function eventsOf(u) {
  const ev = [];
  // 같은 날 안에서는 실제 진행 순서(접수 → 대여 → 검수 → 수리 → 자산 → 반품 마감)대로: 시각이 없는 기록이 많아서 넣은 순서를 씀
  const add = (at, what, detail = '', ref = '') => { if (at) ev.push({ at: String(at).slice(0, 16), what, detail, ref, seq: ev.length }); };
  let rmaEnd = null;
  const r = u.rma;
  if (r) {
    add(r.acceptDate, `${r.type} 접수`, [codeName('RETURN_REASON', r.reasonCode), r.reason].filter(Boolean).join(' · '), r.id);
    add(r.pickupDate, '회수 요청', r.progress || '', r.id);
    add(r.shippedAt, '교환품 발송', r.shipTxnId || '', r.id);
    add(r.arrivedDate, '입고', [r.condition, whName(r.receivedWarehouseId)].filter(Boolean).join(' · '), r.id);
    // 택배사 보상 (돈 갈래)
    add(r.compAppliedDate, '택배사 보상 신청', [r.compCarrier, r.compAccidentNo && `사고번호 ${r.compAccidentNo}`, r.compTrackingNo && `송장 ${r.compTrackingNo}`].filter(Boolean).join(' · '), r.id);
    add(r.compDocsDate, '보상 서류 제출', r.compAmount ? `청구 ${Number(r.compAmount).toLocaleString('ko-KR')}원` : '', r.id);
    if (COMP_RESULTS.includes(r.compStatus)) add(r.compResultDate, `보상 ${compStatusLabel(r.compStatus)}`, r.compApproved ? `${Number(r.compApproved).toLocaleString('ko-KR')}원` : String(r.compMemo || '').split(' / ').pop(), r.id);
    if (r.compStatus === '안함') add(r.compResultDate, '보상 안 함', String(r.compMemo || '').split(' / ').pop().replace(/^보상 안 함:\s*/, ''), r.id);
    if (['처리완료', '취소'].includes(r.status)) rmaEnd = () => add(r.doneDate, r.status === '취소' ? '접수 취소' : '반품 처리 완료', r.disposition || '', r.id);
  }
  if (u.item) add(u.item.createdAt, '대여 장비 등록', u.item.stockTxnId ? `일반 재고에서 꺼냄 (${u.item.stockTxnId})` : '', u.item.code);
  u.rentals.forEach((x) => {
    add(x.startDate, '대여 시작', `${x.renter || ''} · 반납 예정 ${x.dueDate || '-'}`, x.id);
    add(x.returnedDate, '반납', x.returnCondition || '', x.id);
    if (x.status === '취소') add(x.updatedAt, '대여 취소', `${(x.memo || '').split(' / ').pop()} · ${x.updatedBy || ''}`, x.id);
  });
  // 고객 연락·반납일 연장 (메모 칸의 "날짜 연락함: …" 줄)
  const contactLines = (text, ref) => String(text || '').split(' / ').forEach((ln) => {
    const m = ln.match(/^(\d{4}-\d{2}-\d{2}) 연락함: (.*)$/);
    if (m) add(m[1], /^반납일 /.test(m[2]) ? '반납일 연장' : '고객 연락', m[2], ref);
  });
  u.rentals.forEach((x) => contactLines(x.memo, x.id));
  if (u.rma) contactLines(u.rma.progress, u.rma.id);
  u.insps.forEach((q) => {
    add(q.createdAt, '검수 대기 등록', q.symptom || '', q.id);
    if (q.status === '완료') add(q.inspectedAt, '검수 판정', [INSP_LABEL[q.result] || q.result, (q.memo || '').split(' / ')[0], q.inspector].filter(Boolean).join(' · '), q.id);
    if (q.status === '취소') add(q.updatedAt, '검수 취소 (입고 되돌림)', `${q.memo || ''} · ${q.updatedBy || ''}`, q.id);
    if (q.status === '대기' && /되돌림/.test(q.memo || '')) add(q.updatedAt, '검수 판정 되돌림', `${(q.memo || '').split(' / ').pop()} · ${q.updatedBy || ''}`, q.id);
  });
  u.repairs.forEach((s) => {
    add(s.acceptDate || s.createdAt, '수리 접수', [s.symptom, s.diagnosis && `진단: ${s.diagnosis}${s.partsNeed === 'Y' ? ' (부품 필요)' : s.partsNeed === 'N' ? ' (부품 필요 없음)' : ''}`].filter(Boolean).join(' · '), s.id);
    (state.repairParts || []).filter((p) => p.repairId === s.id).forEach((p) => { add(p.orderDate, '부품 발주', `${p.name} ${p.qty}개`, s.id); add(p.arrivedDate, '부품 도착', p.name, s.id); });
    if (s.status === '취소') add(s.updatedAt, '수리 취소 (판정 되돌림)', s.updatedBy || '', s.id);
    add(s.repairedDate, '수리 완료', [s.content, s.repairer].filter(Boolean).join(' · '), s.id);
    if (['완료', '수리불가'].includes(s.status)) add(s.doneDate, s.status === '수리불가' ? '수리 불가' : '판매 등록', repairResultLabel(s.result), s.id);
  });
  u.assets.forEach((a) => {
    add(a.createdAt, '자산 등록', `${codeName('ASSET_STATUS', a.status)} · ${whName(a.warehouseId)}`, a.id);
    if (a.state === '종료') add(a.closedAt, '자산 종료', a.closeReason || '', a.id);
  });
  rmaEnd?.();
  return sortEvents(ev);
}

/** 날짜순, 같은 날이면 진행 순서(seq)대로 */
export function sortEvents(ev) {
  return ev.map((e, i) => ({ ...e, seq: e.seq ?? 1000 + i })).sort((a, b) => a.at.slice(0, 10).localeCompare(b.at.slice(0, 10)) || a.seq - b.seq);
}

/** 상세 화면용: 자산 이력·대여 장비 변경 이력까지 읽어 합침 */
export async function detailEvents(u) {
  const ev = [...u.events];
  for (const a of u.assets) {
    try { (await assetHistory(a.id)).forEach((h) => { if (!/등록|종료/.test(h.event)) ev.push({ at: String(h.at).slice(0, 16), what: h.event, detail: h.reason || '', ref: a.id }); }); } catch { /* 이력 없이 */ }
  }
  if (u.item) {
    try { (await itemHistory(u.item.code)).logs.filter((h) => !/대여|반납/.test(h.event)).slice(0, 30).forEach((h) => ev.push({ at: String(h.at).slice(0, 16), what: h.event, detail: [h.field, h.before && `${h.before} → ${h.after}`, h.reason].filter(Boolean).join(' · '), ref: h.code })); } catch { /* 이력 없이 */ }
  }
  return sortEvents(ev);
}

/** 스캔·입력한 글자 → 라벨 번호. QR 주소(…#/units?id=R000001, …?open=A000001)나 번호 그대로 모두 받음 */
export function labelIdOf(text) {
  const t = String(text || '').trim();
  const m = t.match(/[?&](?:id|open)=([^&#\s]+)/);
  return decodeURIComponent(m ? m[1] : t).trim().toUpperCase();
}

/** 번호 → 물건 (없으면 null) */
export async function findUnit(text, { force = false } = {}) {
  const id = labelIdOf(text);
  if (!id) return null;
  let c = await loadUnits(force);
  if (!c.index.has(id) && !force) c = await loadUnits(true); // 방금 다른 사람이 등록한 건일 수 있음
  return c.index.get(id) || null;
}

export const productOf = (u) => state.products.find((p) => p.id === (u.productId || u.rma?.productId || u.assets[0]?.productId || u.insps[0]?.productId));
/** 라벨 QR 주소: 휴대폰 카메라로 찍으면 이 물건 화면이 열림 */
export const unitUrl = (id) => `${location.origin}${location.pathname}#/units?id=${encodeURIComponent(id)}`;
export const daysSince = (at) => (at ? Math.max(0, Math.floor((Date.now() - new Date(`${day(at)}T00:00:00`).getTime()) / 864e5)) : 0);
