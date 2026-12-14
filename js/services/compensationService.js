// 택배사 파손 보상: 물건 처리(입고 → 검수 → 수리 → 판매 등록)와 따로 가는 "돈 갈래"
//   신청(사고 접수) → 서류 제출(사진·수리비) → 결과(승인·부분 승인·반려). 받지 않기로 하면 "보상 안 함"
//   입금 확인은 하지 않습니다(결과에 적은 승인 금액까지만).
// 규칙: 사유가 파손(RR05)인 건은 보상을 신청하거나 "보상 안 함"을 고르기 전에는 정상 입고 · 검수 판정(수리 진행 말고는 모두) ·
//   수리 완료 · 수리 불가(폐기·부품용·택배사 인계)를 할 수 없습니다 (택배사가 물건을 확인하기 전에 물건이 바뀌거나 없어지지 않게).
// 기한: 택배 표준약관 제25조 — 받은 날부터 14일 안에 택배사에 알려야 함. 기준일: 직접 넣은 기준일(고객 수령일 칸) >
//   파손 사유면 출고일(고객에게 갈 때 깨짐) / 다른 사유면 우리 입고일(반품 오는 길에 깨짐) > 접수일
// 시트: 반품교환 시트 맨 뒤 열(보상상태·보상택배사·…·파손사진). 예전 처리상태 "보상신청·보상완료·…" 건도 그대로 읽음
import { SHEET } from '../core/schema.js';
import { state, notifyStateChange } from '../core/state.js';
import { table, withLock, ApiError, driveApi } from './api.js';
import { writeLog } from './dbService.js';
import { shrinkImage, freightSummary } from './freightService.js';
import { nowString, dateString } from '../utils/formatter.js';

export const DAMAGE_REASON = 'RR05';
export const COMP_RESULTS = ['승인', '부분승인', '반려'];
export const COMP_STATUSES = ['신청', '서류제출', ...COMP_RESULTS, '안함'];
export const CARRIERS = ['CJ대한통운', '롯데택배', '한진택배', '로젠택배', '우체국택배', '경동택배', '대신택배', '쿠팡(로켓배송)'];
// 자주 쓰는 줄임말·띄어쓰기 → 정해진 이름 (택배사별 합계가 "CJ"·"CJ 대한통운"으로 쪼개지지 않게)
const CARRIER_ALIAS = [[/^(cj|씨제이|대한통운|cj대한통운|cjlogistics)/, 'CJ대한통운'], [/^(롯데|lotte)/, '롯데택배'], [/^(한진|hanjin)/, '한진택배'], [/^(로젠|logen)/, '로젠택배'],
  [/^(우체국|epost|우편)/, '우체국택배'], [/^경동/, '경동택배'], [/^대신/, '대신택배'], [/^(쿠팡|로켓)/, '쿠팡(로켓배송)']];
export function normalizeCarrier(v) {
  const t = String(v || '').trim(); if (!t) return '';
  const k = t.toLowerCase().replace(/[\s()·._-]/g, '');
  return CARRIER_ALIAS.find(([re]) => re.test(k))?.[1] || t;
}
export const PHOTO_KINDS = ['외박스', '송장', '파손 부위', '기타'];
export const NOTICE_DAYS = 14;
const LEGACY = { 보상신청: '신청', 보상완료: '승인', 보상부분승인: '부분승인', 보상반려: '반려' };
export const compStatusLabel = (s) => ({ 신청: '신청함', 서류제출: '서류 제출', 승인: '승인', 부분승인: '부분 승인', 반려: '반려', 안함: '보상 안 함' }[s] || s || '');

const who = () => state.user?.email || '';
const won = (n) => `${Number(n || 0).toLocaleString('ko-KR')}원`;
const addDays = (d, n) => { const t = new Date(`${d}T00:00:00`); t.setDate(t.getDate() + n); return dateString(t); };
const dayGap = (a, b) => Math.round((new Date(`${b}T00:00:00`) - new Date(`${a}T00:00:00`)) / 864e5);
const money = (v) => Math.max(0, Math.floor(Number(String(v ?? '').replace(/[,\s원]/g, '')) || 0));
const isDate = (v) => /^\d{4}-\d{2}-\d{2}$/.test(String(v || ''));

/** 지금 보상 상태 (새 열이 비어 있으면 예전 처리상태에서) */
export const compStatusOf = (r) => r?.compStatus || LEGACY[r?.status] || '';
export const isDamage = (r) => r?.reasonCode === DAMAGE_REASON;
/** 파손인데 아직 보상을 신청하지도, "보상 안 함"을 고르지도 않은 건 → 수리·폐기 보류 */
export const compHold = (r) => !!r && isDamage(r) && !compStatusOf(r) && r.status !== '취소';

/** 보상 신고 기한: { due, basis, base, left(남은 날, 음수면 지남) } */
export function compDue(r, today = dateString()) {
  // 파손 사유(고객에게 가다 깨짐)는 출고일, 다른 사유인데 보상하는 건(반품 오다 깨짐)은 우리가 받은 날
  const ours = !isDamage(r) && isDate(r?.arrivedDate);
  const pick = r?.compReceivedDate ? [r.compReceivedDate, '기준일(직접 넣음)'] : ours ? [r.arrivedDate, '우리 입고일']
    : r?.outDate ? [r.outDate, '출고일'] : r?.arrivedDate && !isDamage(r) ? [r.arrivedDate, '우리 입고일'] : [r?.acceptDate || '', '접수일'];
  const [base, basis] = pick;
  if (!isDate(base)) return null;
  const due = addDays(base, NOTICE_DAYS);
  return { due, basis, base, left: dayGap(today, due) };
}

/**
 * 화면용 요약: { status, target, hold, done, step(0 신청 전·1 신청·2 서류·3 끝), label, level(danger·warn·info·ok·mute), due }
 */
export function compInfo(r) {
  const status = compStatusOf(r);
  const target = isDamage(r) || !!status;
  const hold = compHold(r);
  const done = COMP_RESULTS.includes(status) || status === '안함';
  const step = !status ? 0 : status === '신청' ? 1 : status === '서류제출' ? 2 : 3;
  const due = !status && target && r.status !== '취소' ? compDue(r) : null;
  let label = ''; let level = 'mute';
  if (!target) return { status, target, hold, done, step, label, level, due };
  if (r.status === '취소' && !status) { label = '접수 취소'; }
  else if (!status) {
    label = due ? (due.left < 0 ? `보상 신청 전 · 신고 기한 ${-due.left}일 지남` : `보상 신청 전 · 신고 기한 D-${due.left}`) : '보상 신청 전';
    level = due && due.left <= 3 ? 'danger' : 'warn';
  } else if (status === '신청') { label = `보상 신청함${r.compCarrier ? ` · ${r.compCarrier}` : ''} · 서류 제출 전`; level = 'info'; }
  else if (status === '서류제출') { label = `서류 제출 · 결과 기다림${r.compAmount ? ` (${won(r.compAmount)})` : ''}`; level = 'info'; }
  else if (status === '반려') { label = '보상 반려'; level = 'mute'; }
  else if (status === '안함') { label = '보상 안 함'; level = 'mute'; }
  else { label = `보상 ${compStatusLabel(status)}${r.compApproved ? ` ${won(r.compApproved)}` : ''}`; level = 'ok'; }
  return { status, target, hold, done, step, label, level, due };
}

/** 수리·폐기 전에 부름 (잠금 안, 시트에서 새로 읽은 반품 행으로). what = '수리 완료' 등 */
export function assertNotHeld(rma, what) {
  if (!compHold(rma)) return;
  throw new ApiError('validation', `파손 건(${rma.id})은 택배사 보상을 먼저 신청해야 합니다 (막힌 처리: ${what}). 물건 카드나 반품/교환 화면의 "택배사 보상"에서 신청하세요. 제품에 이상이 없거나 보상을 받지 않을 거면 "보상 안 함"에 이유(예: 제품 정상)를 적으면 바로 진행됩니다.`);
}

/** 이 반품에서 나온 수리 건들 (취소 제외) */
function repairsOfRma(rmaId) {
  const insp = new Set((state.inspections || []).filter((q) => q.sourceType === '반품교환' && q.sourceId === rmaId).map((q) => q.id));
  return (state.repairs || []).filter((s) => s.status !== '취소' && ((s.sourceType === '반품교환' && s.sourceId === rmaId) || insp.has(s.inspectionId)));
}

/**
 * 청구 금액 제안 (약관: 고칠 수 있으면 실제 수리비를 배상) = 부품비 + 공임 + 운임(반품배송비 시트)
 * { parts, labor, freight, total, repaired(수리 완료했는지), repairs }
 */
export function suggestAmount(rma) {
  const reps = repairsOfRma(rma.id);
  let parts = 0; let labor = 0;
  reps.forEach((s) => {
    const lines = (state.repairParts || []).filter((p) => p.repairId === s.id && p.state !== '취소');
    parts += s.partsCost || lines.reduce((a, p) => a + (p.unitCost || 0) * (p.qty || 0), 0);
    labor += s.laborCost || 0;
  });
  let freightAll = 0;
  try { freightAll = state.rmaFreight ? freightSummary(rma).total : 0; } catch { freightAll = 0; }
  // 운임을 이미 "배송비 청구"로 따로 청구했으면 보상 청구에서는 뺌 (같은 운임을 두 번 청구하지 않게)
  const freightClaimed = ['청구함', '입금완료', '일부입금'].includes(rma.claimStatus || '');
  const freight = freightClaimed ? 0 : freightAll;
  return { parts, labor, freight, freightAll, freightClaimed, total: parts + labor + freight, repaired: reps.some((s) => ['수리완료', '완료'].includes(s.status)), repairs: reps };
}

// ---------- 저장 ----------
// 보상 칸은 잠금 안에서 최신 행을 다시 읽어 그 위에 보상 칸만 덮어씀 → 그사이 다른 사람이 사진을 올리거나
// 입고·검수를 해도 실패하지 않음. 단계가 이미 바뀌었으면(예: 다른 사람이 먼저 신청) 각 저장 함수가 최신 행을 보고 막음
async function freshRma(rma) {
  let cur = rma._row ? await table.readRow(SHEET.RMA, rma._row) : null;
  if (!cur || cur.id !== rma.id) cur = (await table.read(SHEET.RMA)).find((x) => x.id === rma.id) || null; // 행이 밀렸으면 번호로 찾음
  if (!cur) throw new ApiError('validation', '반품·교환 건을 찾을 수 없습니다. 새로고침해 주세요.');
  return cur;
}
async function saveComp(rma, label, fn) {
  const saved = await withLock(`택배사 보상 ${label}`, async () => {
    const cur = await freshRma(rma);
    const patch = await fn(cur);
    // 예전 처리상태 "보상신청"은 물건 처리상태로 돌려 놓음 (보상은 이제 따로 관리)
    if (cur.status === '보상신청') patch.status = cur.arrivedDate ? '입고완료' : '입고대기';
    const next = { ...cur, ...patch, updatedAt: nowString(), updatedBy: who(), version: (cur.version || 0) + 1 };
    await table.writeRow(SHEET.RMA, cur._row, next);
    return next;
  });
  if (state.rma) state.rma = state.rma.map((x) => (x.id === saved.id ? saved : x));
  notifyStateChange();
  await writeLog('반품교환', '택배사 보상', saved.id, `${label}: ${compInfo(saved).label}`.slice(0, 1000));
  return saved;
}
const note = (old, add) => [old, add].filter(Boolean).join(' / ').slice(0, 500);
const detailPatch = (v) => {
  const p = {};
  if (v.carrier !== undefined) p.compCarrier = normalizeCarrier(v.carrier).slice(0, 50);
  if (v.trackingNo !== undefined) p.compTrackingNo = String(v.trackingNo || '').replace(/[\s-]/g, '').slice(0, 50);
  if (v.accidentNo !== undefined) p.compAccidentNo = String(v.accidentNo || '').trim().slice(0, 50);
  if (v.receivedDate !== undefined) {
    if (v.receivedDate && !isDate(v.receivedDate)) throw new ApiError('validation', '고객 수령일을 날짜로 넣어 주세요.');
    p.compReceivedDate = v.receivedDate || '';
  }
  return p;
};

/** 보상 신청 (사고 접수). 보상 안 함으로 했던 건도 다시 신청 가능 */
export function applyComp(rma, v = {}) {
  return saveComp(rma, '신청', async (cur) => {
    const st = compStatusOf(cur);
    if (st && st !== '안함') throw new ApiError('validation', `이미 보상을 ${compStatusLabel(st)} 상태입니다.`);
    if (cur.status === '취소') throw new ApiError('validation', '취소된 접수입니다.');
    const p = detailPatch(v);
    if (!p.compCarrier) throw new ApiError('validation', '어느 택배사에 신청했는지 골라 주세요.');
    const day = v.appliedDate || dateString();
    if (!isDate(day)) throw new ApiError('validation', '신청일을 날짜로 넣어 주세요.');
    return { ...p, compStatus: '신청', compAppliedDate: day, compAmount: money(v.amount) || cur.compAmount || 0, compDocsDate: '', compResultDate: '', compApproved: 0, compMemo: note(cur.compMemo, v.memo) };
  });
}

/** 서류 제출 (사진·수리비 내역 등). 신청 금액 확정 */
export function submitDocs(rma, v = {}) {
  return saveComp(rma, '서류 제출', async (cur) => {
    if (compStatusOf(cur) !== '신청') throw new ApiError('validation', '보상 신청한 건만 서류 제출을 기록할 수 있습니다.');
    const amount = money(v.amount);
    if (!amount) throw new ApiError('validation', '청구 금액을 넣어 주세요 (수리비·운임 합계 등).');
    const day = v.docsDate || dateString();
    if (!isDate(day)) throw new ApiError('validation', '제출일을 날짜로 넣어 주세요.');
    return { ...detailPatch(v), compStatus: '서류제출', compDocsDate: day, compAmount: amount, compMemo: note(cur.compMemo, v.memo) };
  });
}

/** 결과: 승인 · 부분승인 · 반려 (이미 적은 결과를 고칠 때도 같은 함수) */
export function recordResult(rma, v = {}) {
  return saveComp(rma, '결과', async (cur) => {
    const st = compStatusOf(cur);
    if (!['신청', '서류제출', ...COMP_RESULTS].includes(st)) throw new ApiError('validation', '보상 신청한 건만 결과를 적을 수 있습니다.');
    if (!COMP_RESULTS.includes(v.result)) throw new ApiError('validation', '승인·부분 승인·반려 중에서 골라 주세요.');
    const approved = v.result === '반려' ? 0 : money(v.approved);
    if (v.result !== '반려' && !approved) throw new ApiError('validation', '승인 금액을 넣어 주세요.');
    const claimed = money(v.amount) || cur.compAmount || 0;
    if (claimed && approved > claimed && !v.overOk) throw new ApiError('validation', `승인 금액(${won(approved)})이 청구 금액(${won(claimed)})보다 큽니다. 0을 더 쳤는지 확인해 주세요.`);
    if (v.result === '반려' && !String(v.memo || '').trim()) throw new ApiError('validation', '반려 이유를 적어 주세요 (다음 신청 때 참고).');
    const day = v.resultDate || dateString();
    if (!isDate(day)) throw new ApiError('validation', '결과 받은 날을 날짜로 넣어 주세요.');
    const amount = money(v.amount) || cur.compAmount || 0;
    return { ...detailPatch(v), compStatus: v.result, compResultDate: day, compApproved: approved, compAmount: amount, compMemo: note(cur.compMemo, v.memo ? `${v.result}: ${String(v.memo).trim()}` : '') };
  });
}

/** 보상 안 함 (금액이 작거나 마켓이 처리하는 등). 이유 필수. 파손 건의 수리·폐기 보류도 풀림 */
export function declineComp(rma, reason) {
  return saveComp(rma, '보상 안 함', async (cur) => {
    const st = compStatusOf(cur);
    if (COMP_RESULTS.includes(st)) throw new ApiError('validation', '이미 결과를 받은 건입니다.');
    if (!String(reason || '').trim()) throw new ApiError('validation', '보상을 받지 않는 이유를 적어 주세요.');
    return { compStatus: '안함', compResultDate: dateString(), compMemo: note(cur.compMemo, `보상 안 함: ${String(reason).trim()}`) };
  });
}

/** 택배사·송장·사고번호·수령일만 고치기 (단계는 그대로) */
export function editCompDetails(rma, v = {}) {
  return saveComp(rma, '정보 수정', async (cur) => {
    const p = detailPatch(v);
    if (v.amount !== undefined) p.compAmount = money(v.amount);
    for (const [k, col, label] of [['appliedDate', 'compAppliedDate', '신청일'], ['docsDate', 'compDocsDate', '서류 제출일']]) {
      if (v[k] === undefined || (!v[k] && !cur[col])) continue;
      if (!isDate(v[k])) throw new ApiError('validation', `${label}을 날짜로 넣어 주세요.`);
      if (cur[col] || (k === 'appliedDate' && compStatusOf(cur))) p[col] = v[k]; // 그 단계를 지난 건만 (예전 건의 빈 신청일은 넣을 수 있음)
    }
    if (v.memo) p.compMemo = note(cur.compMemo, v.memo);
    return p;
  });
}

/** 한 단계 되돌리기 (잘못 누른 경우). 결과·안함 → 서류 제출(또는 신청·신청 전), 서류 제출 → 신청, 신청 → 신청 전 */
export function stepBackComp(rma, reason) {
  return saveComp(rma, '단계 되돌리기', async (cur) => {
    const st = compStatusOf(cur);
    if (!st) throw new ApiError('validation', '되돌릴 단계가 없습니다.');
    if (!String(reason || '').trim()) throw new ApiError('validation', '되돌리는 이유를 적어 주세요.');
    let patch;
    if (COMP_RESULTS.includes(st) || st === '안함') patch = { compStatus: cur.compDocsDate ? '서류제출' : cur.compAppliedDate ? '신청' : '', compResultDate: '', compApproved: 0 };
    else if (st === '서류제출') patch = { compStatus: '신청', compDocsDate: '' };
    else patch = { compStatus: '', compAppliedDate: '', compDocsDate: '' };
    // 예전 처리상태(보상완료 등)로만 남은 건이면 처리상태도 풀어 줌
    if (!cur.compStatus && LEGACY[cur.status] && cur.status !== '보상신청') patch.status = cur.arrivedDate ? '입고완료' : '입고대기';
    return { ...patch, compMemo: note(cur.compMemo, `${compStatusLabel(st)} 되돌림: ${String(reason).trim()}`) };
  });
}

// ---------- 파손 사진 (구글 드라이브 "PROPEL ERP 파손 사진" 폴더) ----------
export function compPhotosOf(r) {
  try { const a = JSON.parse(r?.compPhotos || '[]'); return Array.isArray(a) ? a.filter((x) => x && x.id) : []; } catch { return []; }
}
const FOLDER_KEY = 'propel.damagePhotoFolder';
/** 공용 폴더(시스템 설정 → 파손 사진 공용 폴더): "폴더ID|이름". 비어 있으면 '' */
export const SHARED_FOLDER_SETTING = '파손사진폴더';
export function sharedPhotoFolder() {
  const v = String(state.settings?.find((s) => s.key === SHARED_FOLDER_SETTING)?.value || '');
  const [id, ...name] = v.split('|');
  return id ? { id: id.trim(), name: name.join('|').trim() } : null;
}
async function photoFolder() {
  const key = `${FOLDER_KEY}.${who()}`;
  try { const saved = localStorage.getItem(key); if (saved) return saved; } catch { /* 새로 만듦 */ }
  const f = await driveApi.createFolder('PROPEL ERP 파손 사진', { propel: 'damagePhotos' });
  try { localStorage.setItem(key, f.id); } catch { /* 다음에 새 폴더 */ }
  return f.id;
}
/** 사진 올리기. kind = 외박스·송장·파손 부위·기타 (보상 서류에 쓰는 증거) */
export async function attachCompPhotos(rma, files, kind = '파손 부위') {
  const list = [...(files || [])].filter(Boolean);
  if (!list.length) return rma;
  const bad = list.find((f) => !/^image\/|^application\/pdf$/.test(f.type));
  if (bad) throw new ApiError('validation', `사진(JPG·PNG) 또는 PDF만 올릴 수 있습니다: ${bad.name}`);
  const k = PHOTO_KINDS.includes(kind) ? kind : '기타';
  // 공용 폴더가 정해져 있으면 거기에(직원 계정이 없어져도 사진이 남게), 아니면 올린 사람 드라이브의 "PROPEL ERP 파손 사진"
  const shared = sharedPhotoFolder();
  let folder = shared?.id || '';
  let warn = '';
  if (!folder) { try { folder = await photoFolder(); } catch (e) { console.warn('파손 사진 폴더를 만들지 못해 드라이브 최상위에 올림', e); } }
  const added = [];
  const start = compPhotosOf(rma).length;
  let failed = null;
  for (const [i, file] of list.entries()) {
    try {
      const up = await shrinkImage(file);
      if (up.size > 10 * 1048576) throw new ApiError('validation', `파일이 너무 큽니다: ${file.name} (10MB 이하)`);
      const ext = up.type === 'application/pdf' ? 'pdf' : up.type === 'image/png' ? 'png' : 'jpg';
      const name = `${rma.id}_${k.replace(/\s/g, '')}_${String(start + i + 1).padStart(2, '0')}_${dateString().replace(/-/g, '')}.${ext}`;
      const meta = (p) => ({ name, mimeType: up.type, parents: p ? [p] : [], appProperties: { propel: 'damagePhoto', rmaId: rma.id } });
      let f;
      try { f = await driveApi.upload(up, meta(folder)); } catch (e) {
        if (!(folder && (e.status === 404 || e.status === 403))) throw e;
        if (shared && folder === shared.id) warn = '공용 사진 폴더에 올릴 권한이 없어 내 드라이브에 올렸습니다. 시스템 설정 → "파손 사진 공용 폴더"에서 이 계정으로 폴더를 한 번 골라 주세요.';
        else { try { localStorage.removeItem(`${FOLDER_KEY}.${who()}`); } catch { /* 무시 */ } }
        folder = await photoFolder(); f = await driveApi.upload(up, meta(folder));
      }
      try { await driveApi.shareByLink(f.id); } catch (e) { console.warn('사진 링크 공유 실패 — 올린 사람만 볼 수 있음', e); }
      added.push({ id: f.id, name, kind: k, type: up.type, link: f.webViewLink || `https://drive.google.com/file/d/${f.id}/view` });
    } catch (e) { failed = { e, name: file.name }; break; } // 중간에 끊겨도 이미 올라간 사진은 아래에서 기록
  }
  let saved = rma;
  if (added.length) saved = await saveCompPhotos(rma, (cur) => [...compPhotosOf(cur), ...added], `사진 ${added.length}장 (${k})`);
  if (failed) {
    const msg = `${added.length ? `${added.length}장은 올려 기록했고, ` : ''}"${failed.name}"부터 ${list.length - added.length}장은 올리지 못했습니다: ${failed.e.message || failed.e}. 남은 사진만 다시 올려 주세요.`;
    throw new ApiError(failed.e.code || 'network', msg);
  }
  if (warn) saved = { ...saved, _warn: warn };
  return saved;
}
export function removeCompPhoto(rma, fileId) {
  return saveCompPhotos(rma, (cur) => compPhotosOf(cur).filter((x) => x.id !== fileId), '사진 빼기');
}
async function saveCompPhotos(rma, fn, label) {
  const saved = await withLock('파손 사진', async () => {
    // 사진은 다른 칸과 겹칠 일이 적어 최신 행에 덧붙임 (버전 충돌로 올린 사진을 잃지 않게)
    const rows = await table.read(SHEET.RMA);
    const cur = rows.find((x) => x.id === rma.id);
    if (!cur) throw new ApiError('validation', '반품·교환 건을 찾을 수 없습니다.');
    const next = { ...cur, compPhotos: JSON.stringify(fn(cur)), updatedAt: nowString(), updatedBy: who(), version: (cur.version || 0) + 1 };
    await table.writeRow(SHEET.RMA, cur._row, next);
    return next;
  });
  if (state.rma) state.rma = state.rma.map((x) => (x.id === saved.id ? saved : x));
  notifyStateChange();
  await writeLog('반품교환', '파손 사진', saved.id, label);
  return saved;
}
/** 사진 종류별 장수 { 외박스: 1, … } */
export const photoCounts = (r) => compPhotosOf(r).reduce((a, x) => { a[x.kind || '기타'] = (a[x.kind || '기타'] || 0) + 1; return a; }, {});

// ---------- 목록·통계 ----------
/** 보상 탭에 나올 건: 파손이거나 보상 기록이 있는 건 (취소 중 보상 기록 없는 건 제외) */
export const isCompRow = (r) => !!compStatusOf(r) || (isDamage(r) && r.status !== '취소');
/** 보상 검색용 글자 (사고번호·송장번호·택배사) — 송장은 숫자만 비교 */
export const compSearchText = (r) => [r.compAccidentNo, r.compCarrier, r.compTrackingNo].filter(Boolean).join(' ');

/** 건별 손익: 수리비(부품+공임) + 운임 − 보상 승인 금액 − 배송비 청구로 따로 받은 돈 */
export function compLoss(r) {
  const s = suggestAmount(r);
  const cost = s.parts + s.labor + s.freightAll;
  const freightBack = ['입금완료', '일부입금'].includes(r.claimStatus || '') ? (r.settledAmount || 0) : 0;
  return { ...s, cost, approved: r.compApproved || 0, freightBack, loss: cost - (r.compApproved || 0) - freightBack };
}

/** 택배사별 합계: [{ carrier, count, pending, approvedN, rejected, declined, applied, approved, cost, loss }] */
export function compStats(list) {
  const map = new Map();
  list.forEach((r) => {
    const st = compStatusOf(r);
    const key = r.compCarrier || (st ? '(택배사 미입력)' : '(신청 전)');
    const o = map.get(key) || { carrier: key, count: 0, pending: 0, approvedN: 0, rejected: 0, declined: 0, applied: 0, approved: 0, cost: 0, loss: 0 };
    const l = compLoss(r);
    o.count += 1;
    if (['신청', '서류제출'].includes(st)) o.pending += 1;
    if (['승인', '부분승인'].includes(st)) o.approvedN += 1;
    if (st === '반려') o.rejected += 1;
    if (st === '안함') o.declined += 1;
    o.applied += st && st !== '안함' ? (r.compAmount || 0) : 0;
    o.approved += r.compApproved || 0;
    o.cost += l.cost; o.loss += l.loss;
    map.set(key, o);
  });
  return [...map.values()].sort((a, b) => b.count - a.count);
}

/** 엑셀: 시트 1 보상 목록, 시트 2 택배사별, 시트 3 제품별 파손 */
export function compWorkbook(list) {
  const pname = (pid) => state.products.find((p) => p.id === pid);
  const rows = list.map((r) => {
    const i = compInfo(r); const l = compLoss(r); const due = compDue(r);
    const base = compDue(r, '9999-12-31'); // 기준일만 쓰려고 (남은 날 계산 없이)
    return [r.id, r.acceptDate, r.type, r.channel, r.orderNo || '', pname(r.productId)?.groupId || '', r.productName, r.receiver, r.mobile || '',
      r.compCarrier, r.compTrackingNo, r.compAccidentNo, compStatusLabel(i.status) || '신청 전', base ? `${base.base} (${base.basis})` : '', due ? due.due : '',
      r.compAppliedDate, r.compDocsDate, r.compAmount || 0, r.compResultDate, r.compApproved || 0,
      l.parts + l.labor, l.freightAll, l.freightBack, l.loss, compPhotosOf(r).length, r.compMemo, compPhotosOf(r).map((x) => x.link).join(' ')];
  });
  const stats = compStats(list).map((s) => [s.carrier, s.count, s.pending, s.approvedN, s.rejected, s.declined, s.applied, s.approved, s.cost, s.loss]);
  const byProd = new Map();
  list.forEach((r) => {
    const k = pname(r.productId)?.groupId || r.productName || '(제품 미정)';
    const o = byProd.get(k) || [k, 0, 0, 0];
    const l = compLoss(r); o[1] += 1; o[2] += r.compApproved || 0; o[3] += l.loss;
    byProd.set(k, o);
  });
  return [
    { name: '보상 목록', header: ['접수번호', '접수일', '구분', '마켓', '주문번호', '모델', '제품명', '고객', '연락처', '택배사', '송장번호', '사고접수번호', '보상 상태', '기한 기준일', '신고 기한', '신청일', '서류 제출일', '청구 금액', '결과일', '승인 금액', '수리비(부품+공임)', '운임', '운임 따로 받은 돈', '손실(수리비+운임−승인−운임 받은 돈)', '사진', '메모', '사진 링크'], rows },
    { name: '택배사별', header: ['택배사', '건수', '진행 중', '승인', '반려', '보상 안 함', '청구 금액', '승인 금액', '수리비+운임', '손실'], rows: stats },
    { name: '제품별 파손', header: ['모델', '파손 건수', '승인 금액', '손실'], rows: [...byProd.values()].sort((a, b) => b[1] - a[1]) },
  ];
}
