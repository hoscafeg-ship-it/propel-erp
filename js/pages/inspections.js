// 검수 패널: 반품 불량품·대여 반납 이상 장비를 확인하고 판정 → 일반재고 복귀 / 자산관리 / 폐기
import { state, onStateChange, notifyStateChange } from '../core/state.js';
import { escapeHtml } from '../utils/formatter.js';
import { renderTable } from '../components/table.js';
import { openModal, toast } from '../components/modal.js';
import { warehouseOptions, kindChip } from '../components/formParts.js';
import { loadInspections, loadRma, resolveInspection, INSPECTION_RESULTS, RENTAL_INSPECTION_RESULTS } from '../services/rmaService.js';
import { compHold } from '../services/compensationService.js';
import { codeName } from '../services/dbService.js';
import { printLabelsFor } from '../components/unitLabel.js';

let tab = '대기'; let page = 1; let unsubscribe = null;
const picked = new Set(); // 라벨 인쇄할 검수 건
/** 라벨 인쇄: 처음 붙인 물건 라벨(반품 R·대여 품목코드)과 같은 라벨. 같은 물건은 한 장만 */
async function printFor(ids) { try { await printLabelsFor(ids); } catch (e) { toast(e.message, 'error'); } }
const LABEL_ACTION = (id) => ({ label: '라벨 인쇄 (A4)', onClick: async () => { await printFor([id]); return false; } });
const model = (pid) => state.products.find((p) => p.id === pid)?.groupId || pid || '';
const resultLabel = (r) => (r === '정상' ? '정상' : r === 'REPAIR' ? '수리로 보냄' : r === 'DISPOSED' || r === '폐기' ? '폐기' : r === '수리필요' ? '수리 필요' : r === '택배사인계' ? '택배사 인계' : codeName('ASSET_STATUS', r));
const rentalItem = (code) => state.rentalItems?.find((i) => i.code === code);

/**
 * 검수 판정 = 물건 카드와 같은 창 (휴대폰에서 라벨을 찍었을 때와 똑같은 판정 칸·택배사 보상 칸·이력·되돌리기)
 * 카드를 못 찾는 예전 기록만 아래 간단한 창으로
 */
async function openJudge(q) {
  const { openUnit } = await import('../components/unitView.js');
  const m = await openUnit(q.id, { onChanged: () => { state.inspections = null; notifyStateChange(); } });
  if (!m) openResolve(q);
}

function openResolve(q) {
  const rental = q.sourceType === '대여';
  // 파손 건은 택배사 보상 신청(또는 보상 안 함) 전에는 "수리 진행"만
  const hold = !rental && compHold((state.rma || []).find((r) => r.id === q.sourceId));
  const results = (rental ? RENTAL_INSPECTION_RESULTS : INSPECTION_RESULTS).filter(([k]) => !hold || k === 'REPAIR');
  const m = openModal({
    title: `검수 ${q.id}`,
    body: `<dl class="dl">
        <dt>들어온 곳</dt><dd>${escapeHtml(q.sourceType)} ${escapeHtml(q.sourceId)}</dd>
        <dt>${rental ? '대여 장비' : '제품'}</dt><dd><strong>${escapeHtml(rental ? q.assetId : model(q.productId))}</strong>${rental ? ` ${escapeHtml(rentalItem(q.assetId)?.model || '')}` : ''}</dd>
        <dt>증상</dt><dd>${escapeHtml(q.symptom || '–')}</dd>
      </dl>
      ${q.status === '대기' && hold ? `<p class="notice warn" style="margin:14px 0 0">파손 건(${escapeHtml(q.sourceId)})이라 택배사 보상을 신청하기 전에는 <b>수리 진행</b>만 고를 수 있습니다. 제품에 이상이 없으면 반품/교환 → 이 건 → 택배사 보상에서 "보상 안 함"(예: 제품 정상)을 고른 뒤 판정하세요.</p>` : ''}
      ${q.status === '대기' ? `<div class="form-grid" style="margin-top:14px">
        <label class="field"><span>판정</span><select class="input" name="result">${results.map(([k, l]) => `<option value="${k}">${l}</option>`).join('')}</select></label>
        ${rental ? '' : `<label class="field"><span>창고</span><select class="input" name="wh">${warehouseOptions(q.warehouseId)}</select></label>`}
        <label class="field full"><span>검수 메모</span><input class="input" name="memo" maxlength="300" placeholder="확인한 내용"></label>
      </div>
      <p class="td-sub">${rental ? '대여 장비는 판정에 따라 장비 상태가 바뀝니다. 수리 진행이면 대여를 멈추고 수리 메뉴에서 부품 발주·수리를 관리하며, 끝나면 다시 대여 가능이 됩니다.' : '정상이면 일반재고로 입고되고, 수리 진행이면 수리 메뉴에서 부품 발주부터 판매 등록까지 관리합니다. 리퍼·부품 빠짐·기타는 자산관리에 새 자산으로 등록되고, 폐기·택배사 인계는 자산으로 기록 후 바로 종료합니다. 파손 건은 택배사 보상을 신청한 뒤에 폐기·인계할 수 있습니다.'}</p>`
    : `<p><strong>판정:</strong> ${escapeHtml(resultLabel(q.result))} · ${escapeHtml(q.inspectedAt)} · ${escapeHtml(q.inspector)}</p>${q.memo ? `<p class="td-sub">${escapeHtml(q.memo)}</p>` : ''}${q.repairId ? `<p><a href="#/repairs?open=${escapeHtml(q.repairId)}">수리 ${escapeHtml(q.repairId)} 보기</a></p>` : q.resultAssetId ? `<p><a href="#/assets">자산 ${escapeHtml(q.resultAssetId)} 보기</a></p>` : ''}`}`,
    actions: q.status === '대기' ? [{ label: '닫기' }, LABEL_ACTION(q.id), {
      label: '판정 저장', variant: 'primary', submit: true,
      async onClick({ body }) {
        const v = (n) => body.querySelector(`[name=${n}]`)?.value;
        if (v('result') === '택배사인계') { const { confirmSale } = await import('../components/unitActions.js'); if (!(await confirmSale('택배사인계'))) return false; }
        const saved = await resolveInspection(q, { result: v('result'), warehouseId: v('wh'), memo: (v('memo') || '').trim() });
        toast(saved.repairId ? `수리 ${saved.repairId}로 넘겼습니다. 수리 메뉴에서 부품 발주를 진행하세요.` : saved.resultAssetId && !rental ? `자산 ${saved.resultAssetId}로 넘겼습니다.` : saved.resultTxnId ? `일반재고로 입고했습니다 (${saved.resultTxnId}).` : '검수를 마쳤습니다.', 'success');
        return true;
      },
    }] : [{ label: '닫기' }, LABEL_ACTION(q.id)],
  });
  return m;
}

export default {
  title: '검수',
  async render(el, params) {
    el.innerHTML = `
      <div class="page-head"><div><h2>검수</h2><p>반품·교환으로 돌아온 불량품과 대여 반납 때 이상이 있던 장비를 확인합니다.</p></div><div class="head-actions"><button class="btn" data-print title="목록 왼쪽 칸에서 고른 건의 물건 라벨(A4 한 장 = 한 개)">라벨 인쇄</button></div></div>
      <div class="card">
        <div class="tabs"><button data-tab="대기">검수 대기</button><button data-tab="완료">검수 완료</button></div>
        <div data-table><div class="loading"><div class="spinner"></div></div></div>
      </div>`;
    await Promise.all([loadInspections(true), loadRma().catch(() => null)]);
    const { loadRentalItems } = await import('../services/rentalService.js');
    await loadRentalItems();
    const draw = () => {
      el.querySelectorAll('[data-tab]').forEach((b) => b.setAttribute('aria-selected', String(b.dataset.tab === tab)));
      const rows = (state.inspections || []).filter((q) => q.status === tab).slice().sort((a, b) => b.id.localeCompare(a.id));
      renderTable(el.querySelector('[data-table]'), {
        rows, page, pageSize: 50, onPage: (n) => { page = n; draw(); }, rowClass: () => 'clickable',
        empty: tab === '대기' ? '<strong>검수할 물건이 없습니다</strong>' : '<strong>검수 기록이 없습니다</strong>',
        columns: [
          { label: '', headHtml: `<input type="checkbox" data-pickhead ${rows.length && rows.every((x) => picked.has(x.id)) ? 'checked' : ''} aria-label="지금 목록 모두 고르기 (라벨 인쇄용)" title="지금 목록 모두 고르기">`, html: (q) => `<input type="checkbox" data-pick="${escapeHtml(q.id)}" ${picked.has(q.id) ? 'checked' : ''} aria-label="라벨 인쇄할 건 고르기">` },
          { label: '라벨', html: (q) => `<span class="td-main">${escapeHtml(q.sourceType === '대여' ? q.assetId : q.sourceId)}</span><div class="td-sub">검수 ${escapeHtml(q.id)} · ${escapeHtml(q.createdAt.slice(0, 10))}</div>` },
          { label: '종류', html: (q) => `${kindChip(q.sourceType === '대여' ? '대여' : (state.rma || []).find((r) => r.id === q.sourceId)?.type || '반품')}` },
          { label: '제품', html: (q) => (q.sourceType === '대여' ? `<span class="td-main">${escapeHtml(q.assetId)}</span><div class="td-sub">${escapeHtml(rentalItem(q.assetId)?.model || '')}</div>` : `<span class="td-main">${escapeHtml(model(q.productId))}</span>`) },
          { label: '창고', html: (q) => escapeHtml(state.warehouses.find((w) => w.id === q.warehouseId)?.name || '') },
          { label: '증상', html: (q) => `<span class="td-sub">${escapeHtml(q.symptom)}</span>` },
          { label: tab === '대기' ? '' : '판정', html: (q) => `${q.status === '완료' ? `<span class="chip ok">${escapeHtml(resultLabel(q.result))}</span>` : '<span class="chip warn">검수 대기</span>'}<button hidden data-open="${escapeHtml(q.id)}"></button>` },
        ],
      });
    };
    draw();
    el.querySelector('.tabs').addEventListener('click', (e) => { const b = e.target.closest('[data-tab]'); if (b) { tab = b.dataset.tab; page = 1; draw(); } });
    const printBtn = el.querySelector('[data-print]');
    const paintPick = () => { [...picked].forEach((k) => { if (!(state.inspections || []).some((x) => x.id === k)) picked.delete(k); }); printBtn.textContent = picked.size ? `라벨 인쇄 (${picked.size})` : '라벨 인쇄'; };
    paintPick();
    el.querySelector('[data-table]').addEventListener('change', (e) => { if (!e.target.closest('[data-pickhead]')) return; const list = (state.inspections || []).filter((x) => x.status === tab); list.forEach((x) => (e.target.checked ? picked.add(x.id) : picked.delete(x.id))); paintPick(); draw(); });
    printBtn.addEventListener('click', () => {
      if (!picked.size) { toast('라벨을 인쇄할 검수 건을 목록 왼쪽 칸에서 고르세요. 한 건이면 그 건을 열어 "라벨 인쇄"를 눌러도 됩니다.', 'error'); return; }
      printFor([...picked]);
    });
    el.querySelector('[data-table]').addEventListener('click', (e) => {
      if (e.target.closest('[data-pickhead]')) return;
      const cb = e.target.closest('[data-pick]');
      if (cb) { if (cb.checked) picked.add(cb.dataset.pick); else picked.delete(cb.dataset.pick); paintPick(); return; }
      const tr = e.target.closest('tbody tr'); if (!tr) return;
      const q = state.inspections.find((x) => x.id === tr.querySelector('[data-open]')?.dataset.open); if (q) openJudge(q);
    });
    unsubscribe = onStateChange(() => { if (!state.inspections) loadInspections().then(draw); else draw(); });
    // 물건 추적·라벨에서 "검수 판정"을 누르면 그 건의 판정 창을 바로 엶
    const openId = params?.get('open');
    const q0 = openId && state.inspections.find((x) => x.id === openId);
    if (q0) { if (q0.status !== tab) { tab = q0.status; draw(); } openJudge(q0); }
  },
  destroy() { unsubscribe?.(); unsubscribe = null; },
};
