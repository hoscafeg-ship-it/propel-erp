// 반품·교환 배송비와 청구.
//   반품: 출고 배송비 + 회수 배송비 (왕복 운임) / 교환: 출고 + 회수 + 재출고 / AS: 회수 + 재출고
// 불량·파손·기타 건은 이 운임을 제조사·택배사 등에 청구합니다. 운임마다 영수증 파일(사진·PDF)을 구글 드라이브에 올려 연결.
// 청구 상태: (빈칸)미청구 → 청구함 → 입금완료 / 일부입금 / 반려, 또는 청구안함.
// 신뢰를 위해: 청구함·입금 상태에서는 운임을 고칠 수 없고(미청구로 되돌려야 함), 모든 변경은 시스템로그에 남깁니다.
import { SHEET } from '../core/schema.js';
import { state, notifyStateChange } from '../core/state.js';
import { table, withLock, driveApi, ApiError } from './api.js';
import { reserveSequence, writeLog, codeName } from './dbService.js';
import { nowString, dateString } from '../utils/formatter.js';
import { formatSeqId } from '../utils/idGenerator.js';

const who = () => state.user?.email || '';
export const FREIGHT_KINDS = ['출고', '회수', '재출고', '기타'];
export const CLAIM_REASONS = ['RR02', 'RR05', 'RR99']; // 불량, 파손, 기타 → 청구 대상
export const CLAIM_STATUSES = ['미청구', '청구함', '입금완료', '일부입금', '반려', '청구안함'];
const LOCKED = ['청구함', '입금완료', '일부입금'];
export const CLAIM_TO = ['제조사', '택배사', '마켓', '고객', '공급사'];
const MAX_FILE = 10 * 1024 * 1024;
const FOLDER_KEY = 'propel.receiptFolder';

/** 이 건에 보통 드는 운임 */
export function expectedKinds(rma) {
  if (rma.type === '교환') return ['출고', '회수', '재출고'];
  if (rma.type === 'AS') return ['회수', '재출고'];
  if (rma.type === '반품') return ['출고', '회수'];
  return [];
}
export const claimStatus = (rma) => rma.claimStatus || '미청구';
export const isClaimTarget = (rma) => CLAIM_REASONS.includes(rma.reasonCode);
export const isLocked = (rma) => LOCKED.includes(claimStatus(rma));

export async function loadFreight(force = false) {
  if (!state.rmaFreight || force) state.rmaFreight = await table.read(SHEET.RMA_FREIGHT);
  return state.rmaFreight;
}
export const freightOf = (rmaId) => (state.rmaFreight || []).filter((x) => x.rmaId === rmaId && x.active !== 'N');

/** 건별 요약: 합계, 종류별 금액, 영수증 수, 빠진 운임·영수증 */
export function freightSummary(rma) {
  const lines = freightOf(rma.id);
  const byKind = Object.fromEntries(FREIGHT_KINDS.map((k) => [k, lines.filter((l) => l.kind === k).reduce((a, l) => a + (l.amount || 0), 0)]));
  const total = lines.reduce((a, l) => a + (l.amount || 0), 0);
  const withAmount = lines.filter((l) => l.amount > 0);
  const missingKinds = expectedKinds(rma).filter((k) => !lines.some((l) => l.kind === k));
  const noReceipt = withAmount.filter((l) => !l.fileId);
  return { lines, byKind, total, receipts: withAmount.length - noReceipt.length, withAmount: withAmount.length, missingKinds, noReceipt };
}

async function freshRow(sheet, row, label) {
  const cur = await table.readRow(sheet, row._row);
  if (!cur || cur.id !== row.id || cur.version !== row.version) throw new ApiError('conflict', `다른 사용자가 먼저 이 ${label}을(를) 바꿨습니다. 새로고침한 뒤 다시 확인해 주세요.`);
  return cur;
}
const bump = (cur, patch) => ({ ...cur, ...patch, updatedAt: nowString(), updatedBy: who(), version: (cur.version || 0) + 1 });
const won = (n) => `${Number(n || 0).toLocaleString('ko-KR')}원`;

/** 반품교환 행이 청구함·입금 상태면 운임을 못 고치게 (잠금 안) */
async function rmaUnlockedInLock(rmaId) {
  const rows = await table.read(SHEET.RMA);
  const cur = rows.find((x) => x.id === rmaId);
  if (!cur) throw new ApiError('validation', '반품·교환 건을 찾을 수 없습니다. 새로고침해 주세요.');
  if (LOCKED.includes(cur.claimStatus)) throw new ApiError('validation', `이미 "${cur.claimStatus}" 상태라 운임을 고칠 수 없습니다. 고쳐야 하면 청구 상태를 미청구로 되돌린 뒤 고쳐 주세요.`);
  return cur;
}

function cleanLine(raw) {
  const kind = FREIGHT_KINDS.includes(raw.kind) ? raw.kind : '';
  if (!kind) throw new ApiError('validation', '운임 구분(출고·회수·재출고·기타)을 골라 주세요.');
  const amount = Math.round(Number(String(raw.amount ?? '').replace(/[,원\s]/g, '')));
  if (!Number.isFinite(amount) || amount < 0) throw new ApiError('validation', '금액은 0 이상의 숫자로 입력해 주세요.');
  if (amount > 10000000) throw new ApiError('validation', '금액이 너무 큽니다. 다시 확인해 주세요.');
  if (raw.date && !/^\d{4}-\d{2}-\d{2}$/.test(raw.date)) throw new ApiError('validation', '일자 형식이 올바르지 않습니다.');
  return { kind, amount, carrier: String(raw.carrier || '').trim().slice(0, 30), trackingNo: String(raw.trackingNo || '').replace(/\s/g, '').slice(0, 40), date: raw.date || '', memo: String(raw.memo || '').trim().slice(0, 200) };
}

/** 운임 줄 추가 또는 고치기 (line 이 있으면 고침) */
export async function saveFreight(rma, raw, line = null) {
  const v = cleanLine(raw);
  const saved = await withLock('반품 배송비', async () => {
    await rmaUnlockedInLock(rma.id);
    if (line) {
      const cur = await freshRow(SHEET.RMA_FREIGHT, line, '운임');
      const next = bump(cur, v);
      await table.writeRow(SHEET.RMA_FREIGHT, cur._row, next);
      return { next, before: cur };
    }
    const n = await reserveSequence('마지막운임번호', 1);
    const now = nowString();
    const [row] = await table.append(SHEET.RMA_FREIGHT, [{ id: formatSeqId('F', n, 6), rmaId: rma.id, ...v, fileId: '', fileName: '', fileType: '', fileLink: '', active: 'Y', createdAt: now, createdBy: who(), updatedAt: now, updatedBy: who(), version: 1 }]);
    return { next: row, before: null };
  });
  state.rmaFreight = saved.before ? state.rmaFreight.map((x) => (x.id === saved.next.id ? saved.next : x)) : [...(state.rmaFreight || []), saved.next];
  notifyStateChange();
  await writeLog('반품교환', '배송비', rma.id, saved.before
    ? `${saved.next.id} ${saved.next.kind} 운임 수정: ${won(saved.before.amount)} → ${won(saved.next.amount)}`
    : `${saved.next.id} ${saved.next.kind} 운임 ${won(saved.next.amount)} 등록`);
  return saved.next;
}

/** 운임 줄 빼기 (행은 지우지 않고 사용여부 N, 영수증 파일은 드라이브에 그대로) */
export async function removeFreight(rma, line, reason = '') {
  const saved = await withLock('반품 배송비', async () => {
    await rmaUnlockedInLock(rma.id);
    const cur = await freshRow(SHEET.RMA_FREIGHT, line, '운임');
    const next = bump(cur, { active: 'N', memo: [cur.memo, `삭제${reason ? `: ${reason}` : ''} ${nowString()}`].filter(Boolean).join(' / ').slice(0, 200) });
    await table.writeRow(SHEET.RMA_FREIGHT, cur._row, next);
    return next;
  });
  state.rmaFreight = state.rmaFreight.map((x) => (x.id === saved.id ? saved : x));
  notifyStateChange();
  await writeLog('반품교환', '배송비', rma.id, `${saved.id} ${saved.kind} 운임 ${won(saved.amount)} 삭제`);
  return saved;
}

// ---------- 영수증 ----------
/** 사진은 긴 변 1600px JPEG로 줄여서 올림(휴대폰 사진 3~5MB → 보통 300KB 안팎). PDF는 그대로 */
export async function shrinkImage(file) {
  if (!/^image\//.test(file.type) || file.type === 'image/gif') return file;
  try {
    const bmp = await createImageBitmap(file);
    const scale = Math.min(1, 1600 / Math.max(bmp.width, bmp.height));
    if (scale === 1 && file.size < 600 * 1024) return file;
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(bmp.width * scale); canvas.height = Math.round(bmp.height * scale);
    canvas.getContext('2d').drawImage(bmp, 0, 0, canvas.width, canvas.height);
    const blob = await new Promise((res) => canvas.toBlob(res, 'image/jpeg', 0.82));
    return blob && blob.size < file.size ? new File([blob], file.name.replace(/\.\w+$/, '') + '.jpg', { type: 'image/jpeg' }) : file;
  } catch (e) {
    console.warn('영수증 사진 줄이기 실패 — 원본으로 올림', e); // 브라우저가 못 여는 형식(HEIC 등)이면 원본
    return file;
  }
}

/** 내 드라이브의 "PROPEL ERP 영수증" 폴더 (계정마다 하나, 브라우저에 기억) */
async function receiptFolder() {
  const key = `${FOLDER_KEY}.${who()}`;
  try { const saved = localStorage.getItem(key); if (saved) return saved; } catch { /* 기억 못 하면 새로 만듦 */ }
  const f = await driveApi.createFolder('PROPEL ERP 영수증', { propel: 'receipts' });
  try { localStorage.setItem(key, f.id); } catch { /* 다음에 새 폴더를 만들 수 있음 (기능에는 지장 없음) */ }
  return f.id;
}

/** 반품·교환 건마다 하위 폴더: "PROPEL ERP 영수증 / R000123_반품_홍길동" (이미 있으면 그 폴더) */
async function rmaFolder(rma, parentId) {
  // 매번 드라이브에서 찾음 (휴지통에 버린 폴더는 안 찾음 → 새로 만듦)
  let id = '';
  try {
    const found = await driveApi.findByAppProperty('propelRma', rma.id);
    id = found[0]?.id || '';
  } catch (e) { console.warn('반품 폴더 찾기 실패 — 새로 만듦', e); }
  if (!id) {
    const label = String(rma.receiver || rma.productName || '').replace(/[\\/:*?"<>|]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 20);
    const name = [rma.id, rma.type, label].filter(Boolean).join('_');
    id = (await driveApi.createFolder(name, { propel: 'rmaReceipts', propelRma: rma.id }, parentId ? [parentId] : [])).id;
  }
  return id;
}

/**
 * 영수증 올리기 → 운임 줄에 연결. 반품·교환 건마다 폴더를 만들어 그 안에 저장. 파일 이름: 접수번호_구분_일자.확장자
 * 다른 직원도 볼 수 있게 "링크가 있는 사람 보기"로 공유(검색에는 안 나옴)
 */
export async function attachReceipt(rma, line, file) {
  if (!file) throw new ApiError('validation', '파일을 골라 주세요.');
  if (!/^image\/|^application\/pdf$/.test(file.type)) throw new ApiError('validation', '사진(JPG·PNG) 또는 PDF 파일만 올릴 수 있습니다.');
  const up = await shrinkImage(file);
  if (up.size > MAX_FILE) throw new ApiError('validation', `파일이 너무 큽니다 (${(up.size / 1048576).toFixed(1)}MB). 10MB 이하로 올려 주세요.`);
  if (isLocked(rma)) throw new ApiError('validation', `이미 "${claimStatus(rma)}" 상태라 영수증을 바꿀 수 없습니다.`);
  const ext = up.type === 'application/pdf' ? 'pdf' : up.type === 'image/png' ? 'png' : 'jpg';
  const name = `${rma.id}_${line.kind}_${(line.date || dateString()).replace(/-/g, '')}_${line.id}.${ext}`;
  const pickFolder = async () => {
    let root = '';
    try { root = await receiptFolder(); } catch (e) { console.warn('영수증 폴더를 만들지 못함', e); }
    try { return await rmaFolder(rma, root); } catch (e) { console.warn('반품 폴더를 만들지 못해 영수증 폴더에 바로 올림', e); return root; }
  };
  const forget = () => { try { localStorage.removeItem(`${FOLDER_KEY}.${who()}`); } catch { /* 다음 줄에서 다시 찾음 */ } };
  const meta = (folder) => ({ name, mimeType: up.type, parents: folder ? [folder] : [], appProperties: { propel: 'receipt', rmaId: rma.id, freightId: line.id } });
  const folder = await pickFolder();
  let f;
  try {
    f = await driveApi.upload(up, meta(folder));
  } catch (e) {
    if (folder && (e.status === 404 || e.status === 403)) { // 기억한 폴더가 지워졌으면 새로 만들어 다시
      forget();
      f = await driveApi.upload(up, meta(await pickFolder()));
    } else throw e;
  }
  try { await driveApi.shareByLink(f.id); } catch (e) { console.warn('영수증 링크 공유 실패 — 올린 사람만 볼 수 있음', e); }
  const saved = await withLock('영수증 연결', async () => {
    await rmaUnlockedInLock(rma.id);
    const cur = await freshRow(SHEET.RMA_FREIGHT, line, '운임');
    const next = bump(cur, { fileId: f.id, fileName: name, fileType: up.type, fileLink: f.webViewLink || `https://drive.google.com/file/d/${f.id}/view` });
    await table.writeRow(SHEET.RMA_FREIGHT, cur._row, next);
    return { next, old: cur.fileId };
  });
  state.rmaFreight = state.rmaFreight.map((x) => (x.id === saved.next.id ? saved.next : x));
  notifyStateChange();
  await writeLog('반품교환', '영수증', rma.id, `${line.id} ${line.kind} 영수증 ${saved.old ? `교체 (이전 파일 ${saved.old} 은 드라이브에 보관)` : '첨부'}: ${name}`);
  return saved.next;
}

/** 미리보기 주소. 데모·올린 사람은 파일을 직접 받아 보여 주고, 실패하면 구글 썸네일(링크 공유된 파일) */
const previewCache = new Map();
export async function receiptPreviewUrl(line) {
  if (!line.fileId) return '';
  if (previewCache.has(line.fileId)) return previewCache.get(line.fileId);
  let url = '';
  try { url = URL.createObjectURL(await driveApi.fileBlob(line.fileId)); } catch { url = state.demo ? '' : `https://drive.google.com/thumbnail?id=${encodeURIComponent(line.fileId)}&sz=w1200`; }
  previewCache.set(line.fileId, url);
  return url;
}

// ---------- 청구 ----------
/** 청구 정보 저장. status 를 바꾸면 날짜를 자동으로(청구함 → 청구일, 입금 → 입금일) */
export async function saveClaim(rma, raw) {
  const status = raw.claimStatus ?? claimStatus(rma);
  if (!CLAIM_STATUSES.includes(status)) throw new ApiError('validation', '청구 상태가 올바르지 않습니다.');
  const num = (v) => { const n = Math.round(Number(String(v ?? '').replace(/[,원\s]/g, ''))); return Number.isFinite(n) && n >= 0 ? n : NaN; };
  const saved = await withLock('배송비 청구', async () => {
    const rows = await table.read(SHEET.RMA);
    const cur = rows.find((x) => x.id === rma.id);
    if (!cur || cur.version !== rma.version) throw new ApiError('conflict', '다른 사용자가 먼저 이 건을 바꿨습니다. 새로고침한 뒤 다시 확인해 주세요.');
    const lines = (await table.read(SHEET.RMA_FREIGHT)).filter((l) => l.rmaId === cur.id && l.active !== 'N');
    const total = lines.reduce((a, l) => a + (l.amount || 0), 0);
    const patch = {
      claimTo: String(raw.claimTo ?? cur.claimTo ?? '').trim().slice(0, 50),
      claimAmount: raw.claimAmount === undefined || raw.claimAmount === '' ? (cur.claimAmount || total) : num(raw.claimAmount),
      claimMemo: String(raw.claimMemo ?? cur.claimMemo ?? '').trim().slice(0, 300),
      claimStatus: status === '미청구' ? '' : status,
    };
    if (Number.isNaN(patch.claimAmount)) throw new ApiError('validation', '청구 금액은 숫자로 입력해 주세요.');
    if (['청구함', '입금완료', '일부입금', '반려'].includes(status)) {
      if (!patch.claimTo) throw new ApiError('validation', '청구처(제조사·택배사 등)를 입력해 주세요.');
      if (!patch.claimAmount) throw new ApiError('validation', '청구 금액이 0원입니다. 운임을 먼저 입력해 주세요.');
      patch.claimDate = raw.claimDate || cur.claimDate || dateString();
    }
    if (status === '미청구' || status === '청구안함') { patch.claimDate = ''; patch.settledAmount = 0; patch.settledDate = ''; }
    if (['입금완료', '일부입금'].includes(status)) {
      const amt = raw.settledAmount === undefined || raw.settledAmount === '' ? (status === '입금완료' ? patch.claimAmount : NaN) : num(raw.settledAmount);
      if (Number.isNaN(amt) || amt <= 0) throw new ApiError('validation', '입금 금액을 입력해 주세요.');
      if (status === '일부입금' && amt >= patch.claimAmount) throw new ApiError('validation', '입금 금액이 청구 금액과 같거나 많으면 "입금완료"로 처리해 주세요.');
      patch.settledAmount = amt; patch.settledDate = raw.settledDate || cur.settledDate || dateString();
    }
    if (status === '반려') { patch.settledAmount = 0; patch.settledDate = raw.settledDate || dateString(); }
    const next = bump(cur, patch);
    await table.writeRow(SHEET.RMA, cur._row, next);
    return { next, before: cur };
  });
  if (state.rma) state.rma = state.rma.map((x) => (x.id === saved.next.id ? saved.next : x));
  notifyStateChange();
  const b = saved.before; const n = saved.next;
  await writeLog('반품교환', '배송비 청구', n.id, `청구 ${b.claimStatus || '미청구'} → ${n.claimStatus || '미청구'} · ${n.claimTo} ${won(n.claimAmount)}${n.settledAmount ? ` · 입금 ${won(n.settledAmount)}` : ''}`);
  return n;
}

/** 여러 건을 한 번에 "청구함" (청구처를 비운 건은 기본 청구처로) */
export async function markClaimed(list, { claimTo = '', claimDate = dateString() } = {}) {
  const done = []; const errors = [];
  for (const r of list) {
    try { done.push(await saveClaim(state.rma.find((x) => x.id === r.id) || r, { claimStatus: '청구함', claimTo: r.claimTo || claimTo, claimDate })); }
    catch (e) { errors.push(`${r.id}: ${e.message}`); }
  }
  return { done, errors };
}

/** 엑셀 내보내기: 시트 1 청구 목록(건별), 시트 2 운임 내역(영수증 링크) */
export function claimWorkbook(list) {
  const company = (r) => codeName('COMPANY', r.companyCode);
  const reason = (r) => codeName('RETURN_REASON', r.reasonCode);
  const summary = list.map((r) => {
    const s = freightSummary(r);
    return [r.id, r.acceptDate, company(r), r.type, r.channel, r.orderNo, r.receiver, r.productName, reason(r), r.reason,
      s.byKind.출고, s.byKind.회수, s.byKind.재출고, s.byKind.기타, s.total, `${s.receipts}/${s.withAmount}`,
      r.claimTo || '', r.claimAmount || s.total, claimStatus(r), r.claimDate || '', r.settledAmount || 0, r.settledDate || '', r.claimMemo || ''];
  });
  const sumRow = ['합계', '', '', '', '', '', '', '', '', '', ...[10, 11, 12, 13, 14].map((i) => summary.reduce((a, x) => a + (x[i] || 0), 0)), '', '', summary.reduce((a, x) => a + (x[17] || 0), 0), '', '', summary.reduce((a, x) => a + (x[20] || 0), 0), '', ''];
  const lines = list.flatMap((r) => freightOf(r.id).map((l) => [r.id, company(r), r.type, l.kind, l.amount, l.date, l.carrier, l.trackingNo, l.fileName || '(영수증 없음)', l.fileLink || '', l.memo]));
  return [
    { name: '청구 목록', header: ['접수번호', '접수일', '상호', '구분', '주문마켓', '주문번호', '수령인', '제품명', '사유', '상세사유', '출고 운임', '회수 운임', '재출고 운임', '기타 운임', '운임 합계', '영수증', '청구처', '청구 금액', '청구 상태', '청구일', '입금 금액', '입금일', '메모'], rows: [...summary, sumRow] },
    { name: '운임 내역', header: ['접수번호', '상호', '구분', '운임', '금액', '일자', '택배사', '송장번호', '영수증 파일', '영수증 링크', '메모'], rows: lines },
  ];
}
