// ⑦ 자산관리: 리퍼·중고·전시·샘플 등 1개 단위 관리
import { state, onStateChange } from '../core/state.js';
import { allowingNegative } from '../components/stockGuard.js';
import { escapeHtml, fmtNumber } from '../utils/formatter.js';
import { renderTable } from '../components/table.js';
import { openModal, toast } from '../components/modal.js';
import { warehouseOptions, codeOptions, productLabel, warehouseLabel } from '../components/formParts.js';
import { loadAssets, registerAssets, changeStatus, moveAsset, closeAsset, returnToStock, assetHistory, sellAsset, undoReturn, cancelRegistration } from '../services/assetService.js';
import { codeName } from '../services/dbService.js';
import { resolve } from '../services/dictionaryService.js';
import { toCsv, downloadText } from '../utils/exporter.js';
import { printLabelsFor, offerLabel } from '../components/unitLabel.js';

const f = { q: '', status: '', state: '보유', wh: '' };
let pidF = ''; // 재고 화면에서 눌러 들어온 경우: 그 제품 자산만
let page = 1;
let unsubscribe = null;
const STATUS_CHIP = { NEW: 'ok', REFURB: 'info', USED: 'info', DISPLAY: 'warn', DISPOSED: 'mute', SAMPLE: 'warn', MISSING_PART: 'danger', ETC: 'mute' };
const statusChip = (s) => `<span class="chip ${STATUS_CHIP[s] || 'mute'}">${escapeHtml(codeName('ASSET_STATUS', s))}</span>`;

function openRegister() {
  const productInput = openModal({
    title: '자산 등록',
    body: `<div class="form-grid">
      <label class="field full"><span>들어온 경로</span><select class="input" name="source"><option value="CONVERT">일반재고에서 전환 (반품 리퍼, 전시용 등 · 일반재고가 줄어듦)</option><option value="PURCHASE">외부에서 입고 (중고 매입 등 · 일반재고 변화 없음)</option></select></label>
      <label class="field full" data-field="product"><span>제품 (모델코드, 바코드 또는 제품명)</span><input class="input" name="product" list="asset-products" placeholder="예: PHWG190"><datalist id="asset-products">${state.products.filter((p) => p.active !== 'N').map((p) => `<option value="${escapeHtml(p.groupId || p.id)}">${escapeHtml(p.name)}</option>`).join('')}</datalist><span class="hint" data-found></span></label>
      <label class="field"><span>창고</span><select class="input" name="wh">${warehouseOptions()}</select></label>
      <label class="field"><span>상태</span><select class="input" name="status">${codeOptions('ASSET_STATUS', 'REFURB', { only: ['NEW', 'REFURB', 'USED', 'DISPLAY', 'SAMPLE', 'MISSING_PART', 'ETC'] })}</select></label>
      <label class="field"><span>수량 (1개 = 자산 1건)</span><input class="input" name="qty" type="number" min="1" max="50" value="1"></label>
      <label class="field"><span>식별정보</span><input class="input" name="identifier" maxlength="100" placeholder="시리얼, 외관 메모 등"></label>
      <label class="field full"><span>사유</span><input class="input" name="reason" maxlength="200" placeholder="예: 반품 입고 후 점검 결과 리퍼 판정"></label>
    </div>`,
    actions: [{ label: '취소' }, {
      label: '등록', variant: 'primary', submit: true,
      async onClick({ body }) {
        const v = (n) => body.querySelector(`[name=${n}]`).value;
        const r = resolve(v('product'));
        if (!r.product) throw new Error('제품을 찾지 못했습니다. 모델코드나 제품명을 확인해 주세요.');
        const created = await allowingNegative((neg) => registerAssets({ productId: r.product.id, warehouseId: v('wh'), status: v('status'), qty: Math.floor(Number(v('qty'))), source: v('source'), identifier: v('identifier').trim(), reason: v('reason').trim(), allowNegative: neg }));
        toast(`자산 ${created.length}건을 등록했습니다 (${created[0].id}${created.length > 1 ? ` 외 ${created.length - 1}` : ''}).`, 'success');
        setTimeout(() => offerLabel(created.map((a) => a.id), '리퍼·중고·전시 자산으로 등록했습니다.'), 300);
        return true;
      },
    }],
  }).body.querySelector('[name=product]');
  import('../components/newProduct.js').then(({ newProductLink }) => newProductLink(productInput, { note: '자산 등록에서 등록' }));
  productInput.addEventListener('input', (e) => {
    const r = resolve(e.target.value);
    const hint = e.target.closest('.field').querySelector('[data-found]');
    hint.textContent = r.product ? `${r.product.name}` : (e.target.value ? '제품을 찾지 못했습니다' : '');
  });
}

/** 라벨 인쇄: 물건 라벨(A4 한 장 = 한 개)로 통일. 반품에서 나온 리퍼는 처음 반품 라벨 그대로 */
function chooseSizeAndPrint(list) {
  printLabelsFor(list.map((a) => a.id)).catch((e) => toast(e.message, 'error'));
}

async function openDetail(asset) {
  const m = openModal({
    title: `자산 ${asset.id}`, wide: true,
    body: `<dl class="dl">
        <dt>제품</dt><dd>${escapeHtml(productLabel(asset.productId))}</dd>
        <dt>상태</dt><dd>${statusChip(asset.status)} ${asset.state === '종료' ? `<span class="chip mute">종료 · ${escapeHtml(asset.closeReason)}</span>` : '<span class="chip ok">보유</span>'}</dd>
        <dt>창고</dt><dd>${escapeHtml(warehouseLabel(asset.warehouseId))}</dd>
        <dt>식별정보</dt><dd>${escapeHtml(asset.identifier || '–')}</dd>
        <dt>들어온 경로</dt><dd>${escapeHtml(asset.source)} ${asset.sourceTxnId ? `(${escapeHtml(asset.sourceTxnId)})` : ''}</dd>
        <dt>등록</dt><dd>${escapeHtml(asset.createdAt)} · ${escapeHtml(asset.createdBy)}</dd>
      </dl>
      ${asset.state === '보유' ? `<h3 class="section-title">처리</h3>
      <div class="form-grid">
        <label class="field"><span>작업</span><select class="input" name="action">
          <option value="sell">판매 출고 (자산에서 바로 판매)</option><option value="status">상태 변경</option><option value="move">창고 이동</option><option value="close">폐기·기타로 종료</option><option value="unreg">등록 취소 (잘못 등록한 자산)</option>
          <option value="return" ${asset.status === 'NEW' ? '' : 'disabled'}>새제품 판정 → 일반재고로 복귀${asset.status === 'NEW' ? '' : ' (새제품 상태만 가능)'}</option></select></label>
        <div class="field full" data-show="sell"><p class="td-sub" style="margin:0">${escapeHtml(codeName('ASSET_STATUS', asset.status))} 제품은 일반재고(새제품)와 섞지 않고 여기서 바로 판매 처리합니다. 주문 상세에 "[${escapeHtml(codeName('ASSET_STATUS', asset.status))}] 제품명 (${escapeHtml(asset.id)})"으로 남아 나중에 반품 접수도 할 수 있습니다.</p></div>
        <label class="field" data-show="sell"><span>상호 *</span><select class="input" name="sCompany">${codeOptions('COMPANY', '', { allLabel: '— 상호 선택 —' })}</select></label>
        <label class="field" data-show="sell"><span>판매처·경로</span><input class="input" name="sChannel" placeholder="예: 당근, 매장, 스마트스토어"></label>
        <label class="field" data-show="sell"><span>주문번호</span><input class="input" name="sOrderNo"></label>
        <label class="field" data-show="sell"><span>판매가 (메모용)</span><input class="input" name="sPrice" inputmode="numeric"></label>
        <label class="field" data-show="sell"><span>받는 사람</span><input class="input" name="sReceiver"></label>
        <label class="field" data-show="sell"><span>연락처</span><input class="input" name="sMobile" inputmode="tel"></label>
        <label class="field full" data-show="sell"><span>주소</span><input class="input" name="sAddress"></label>
        <label class="field" data-show="status" hidden><span>새 상태</span><select class="input" name="status">${codeOptions('ASSET_STATUS', asset.status, { only: ['NEW', 'REFURB', 'USED', 'DISPLAY', 'SAMPLE', 'MISSING_PART', 'ETC'] })}</select></label>
        <label class="field" data-show="move" hidden><span>이동할 창고</span><select class="input" name="wh">${warehouseOptions(asset.warehouseId)}</select></label>
        <label class="field" data-show="close" hidden><span>종료 구분</span><select class="input" name="closeReason"><option>폐기</option><option>기타</option><option value="판매">판매 (주문 기록 없이 종료만)</option></select></label>
        <div class="field full" data-show="unreg" hidden><p class="td-sub" style="margin:0">${asset.source === '일반재고 전환' ? '일반재고에서 전환해 온 자산이라, 등록을 취소하면 일반재고에 1개가 다시 더해집니다 (취소 거래로 기록).' : `${escapeHtml(asset.source || '외부 입고')}(으)로 들어온 자산이라 재고는 바뀌지 않고, 자산만 "종료(등록 취소)"가 됩니다.`} 사유를 꼭 적어 주세요.</p></div>
        <label class="field full"><span>사유</span><input class="input" name="reason" maxlength="200"></label>
      </div>` : ''}
      ${asset.state === '종료' && asset.closeReason === '일반재고 복귀' ? `<h3 class="section-title">복귀 취소</h3>
      <p class="td-sub">잘못 복귀시켰다면 되돌립니다. 일반재고에서 1개를 빼는 취소 거래를 만들고, 자산은 원래 상태(${escapeHtml(codeName('ASSET_STATUS', asset.status))})로 다시 "보유"가 됩니다.</p>
      <label class="field full"><span>취소 사유</span><input class="input" name="undoReason" maxlength="200" placeholder="예: 중고인데 일반재고로 잘못 복귀"></label>` : ''}
      <h3 class="section-title">상태 변경 이력</h3><div data-history><div class="loading"><div class="spinner"></div></div></div>`,
    actions: asset.state === '보유' ? [{ label: '닫기' }, { label: '라벨 인쇄', onClick: () => { chooseSizeAndPrint([asset]); return false; } }, {
      label: '적용', variant: 'primary', submit: true,
      async onClick({ body }) {
        const v = (n) => body.querySelector(`[name=${n}]`).value;
        const reason = v('reason').trim();
        const act = v('action');
        if (act === 'status') await changeStatus(asset, v('status'), reason);
        if (act === 'move') await moveAsset(asset, v('wh'), reason);
        if (act === 'close') await closeAsset(asset, v('closeReason'), reason);
        if (act === 'return') await returnToStock(asset, reason);
        if (act === 'unreg') {
          const r = await cancelRegistration(asset, reason);
          toast(`자산 ${asset.id} 등록을 취소했습니다.${r.txnId ? ` 일반재고에 1개 다시 더했습니다 (취소 거래 ${r.txnId}).` : ''}`, 'success');
          return true;
        }
        if (act === 'sell') {
          const o = await sellAsset(asset, { companyCode: v('sCompany'), channel: v('sChannel').trim(), orderNo: v('sOrderNo').trim(), price: v('sPrice').trim(), receiver: v('sReceiver').trim(), mobile: v('sMobile').trim(), address: v('sAddress').trim(), reason });
          toast(`판매 출고했습니다. 주문 상세 ${o?.id || ''}에 기록됐습니다 (일반재고는 그대로).`, 'success');
          return true;
        }
        toast('자산을 변경했습니다.', 'success');
        return true;
      },
    }] : [{ label: '닫기' }, { label: '라벨 인쇄', onClick: () => { chooseSizeAndPrint([asset]); return false; } },
      ...(asset.closeReason === '일반재고 복귀' ? [{
        label: '복귀 취소', variant: 'danger', submit: true,
        async onClick({ body }) {
          const reason = body.querySelector('[name=undoReason]').value.trim();
          const res = await allowingNegative((neg) => undoReturn(asset, reason, { allowNegative: neg }));
          toast(`복귀를 취소했습니다. 자산 ${asset.id}은(는) 다시 보유 중이고, 일반재고에서 1개 뺐습니다 (취소 거래 ${res.txnId}).`, 'success');
          return true;
        },
      }] : []),
      ...(asset.closeReason === '판매' ? [{
        label: '판매 취소', variant: 'danger',
        async onClick() {
          const { askReason } = await import('../components/unitActions.js');
          const why = await askReason(`판매 취소 · ${asset.id}`, '잘못 판매 처리했거나 발송 전에 주문이 취소됐을 때 씁니다. 자산은 다시 "보유"가 되고 판매 주문 상세는 "판매 취소"로 남습니다. 손님이 받은 뒤 돌려보낸 경우는 반품으로 접수하세요.');
          if (!why) return false;
          const { undoAssetSale } = await import('../services/undoService.js');
          await undoAssetSale(asset, why);
          await loadAssets(true);
          toast(`판매를 취소했습니다. 자산 ${asset.id}은(는) 다시 보유 중입니다.`, 'success');
          return true;
        },
      }] : [])],
  });
  const actionSel = m.body.querySelector('[name=action]');
  actionSel?.addEventListener('change', () => m.body.querySelectorAll('[data-show]').forEach((x) => { x.hidden = x.dataset.show !== actionSel.value; }));
  const hist = await assetHistory(asset.id);
  const box = m.body.querySelector('[data-history]');
  if (box) box.innerHTML = hist.map((h) => `<div class="list-row"><div class="grow"><strong>${escapeHtml(h.event)}</strong>${h.reason ? ` · ${escapeHtml(h.reason)}` : ''}<div class="td-sub">${escapeHtml(h.at)} · ${escapeHtml(h.by)}${h.toWarehouseId ? ` · ${escapeHtml(warehouseLabel(h.toWarehouseId))}` : ''}</div></div></div>`).join('') || '<p class="td-sub">이력이 없습니다.</p>';
}

export default {
  title: '리퍼·중고 자산',
  async render(el, params) {
    // 재고 화면 "자산" 숫자에서 들어옴: #/assets?pid=제품ID&status=REFURB&wh=창고ID
    pidF = params?.get?.('pid') || '';
    if (pidF) { page = 1; f.q = ''; f.state = '보유'; f.status = params.get('status') || ''; f.wh = params.get('wh') || ''; }
    const pidName = () => { const p = state.products.find((x) => x.id === pidF); return p ? (p.groupId || p.name) : pidF; };
    el.innerHTML = `
      <div class="page-head"><div><h2>리퍼·중고 자산</h2><p>리퍼, 중고, 전시, 샘플처럼 한 개씩 상태를 따로 관리하는 물건입니다. 판매용 일반재고 합계에는 들어가지 않습니다.</p></div><span class="spacer"></span>
        <button class="btn" data-csv>엑셀 다운로드</button><button class="btn" data-labels title="지금 목록에 보이는 자산 라벨을 한 번에 인쇄">라벨 인쇄</button><button class="btn primary" data-new>자산 등록</button></div>
      <div class="kpis" data-kpis></div>
      <div class="card">
        <div class="toolbar">
          <input class="input grow" type="search" name="q" placeholder="자산ID, 제품명, 모델코드, 식별정보">
          <select class="input" name="status">${codeOptions('ASSET_STATUS', '', { allLabel: '전체 상태' })}</select>
          <select class="input" name="state"><option value="보유">보유 중</option><option value="종료">종료</option><option value="">전체</option></select>
          <select class="input" name="wh">${warehouseOptions('', { all: true, includeInactive: true })}</select>
          ${pidF ? `<button class="chip info" type="button" data-clearpid title="모든 제품 자산 보기">${escapeHtml(pidName())} 자산만 ✕</button>` : ''}
        </div>
        <div data-table><div class="loading"><div class="spinner"></div></div></div>
      </div>`;
    el.querySelector('[name=state]').value = f.state;
    el.querySelector('[name=status]').value = f.status;
    el.querySelector('[name=wh]').value = f.wh;
    el.querySelector('[name=q]').value = f.q;
    await loadAssets();
    const list = () => {
      const q = f.q.trim().toLowerCase();
      return (state.assets || []).filter((a) => (!pidF || a.productId === pidF) && (!f.status || a.status === f.status) && (!f.state || a.state === f.state) && (!f.wh || a.warehouseId === f.wh)
        && (!q || [a.id, a.identifier, productLabel(a.productId), state.products.find((p) => p.id === a.productId)?.groupId].some((v) => String(v || '').toLowerCase().includes(q))))
        .sort((a, b) => b.id.localeCompare(a.id));
    };
    const draw = () => {
      const holding = (state.assets || []).filter((a) => a.state === '보유');
      const counts = {};
      holding.forEach((a) => { counts[a.status] = (counts[a.status] || 0) + 1; });
      el.querySelector('[data-kpis]').innerHTML = `<div class="card kpi"><div class="label">보유 자산</div><div class="value num">${fmtNumber(holding.length)}</div></div>`
        + Object.entries(counts).sort((a, b) => b[1] - a[1]).slice(0, 5).map(([s, n]) => `<div class="card kpi"><div class="label">${escapeHtml(codeName('ASSET_STATUS', s))}</div><div class="value num">${fmtNumber(n)}</div></div>`).join('');
      renderTable(el.querySelector('[data-table]'), {
        rows: list(), page, pageSize: 50, onPage: (n) => { page = n; draw(); },
        rowClass: (a) => (a.state === '종료' ? 'inactive' : ''),
        empty: '<strong>조건에 맞는 자산이 없습니다</strong>"자산 등록"으로 리퍼·전시품 등을 추가하세요.',
        columns: [
          { label: '자산ID', html: (a) => `<span class="td-main">${escapeHtml(a.id)}</span>` },
          { label: '제품', html: (a) => `${escapeHtml(productLabel(a.productId).slice(0, 36))}<div class="td-sub">${escapeHtml(state.products.find((p) => p.id === a.productId)?.groupId || '')}</div>` },
          { label: '상태', html: (a) => statusChip(a.status) },
          { label: '창고', html: (a) => escapeHtml(warehouseLabel(a.warehouseId)) },
          { label: '식별정보', html: (a) => `<span class="td-sub">${escapeHtml(a.identifier)}</span>` },
          { label: '진행', html: (a) => (a.state === '종료' ? `<span class="chip mute">종료 · ${escapeHtml(a.closeReason)}</span>` : '<span class="chip ok">보유</span>') },
          { label: '최근 변경', html: (a) => `<span class="td-sub">${escapeHtml(a.updatedAt)}</span>` },
          { label: '', align: 'r', html: (a) => `<button class="btn sm" data-open="${escapeHtml(a.id)}">상세</button>` },
        ],
      });
    };
    draw();
    el.querySelector('.toolbar').addEventListener('input', (e) => { if (e.target.name in f) { f[e.target.name] = e.target.value; page = 1; draw(); } });
    el.addEventListener('click', (e) => {
      const cp = e.target.closest('[data-clearpid]');
      if (cp) { pidF = ''; cp.remove(); page = 1; draw(); return; }
      if (e.target.closest('[data-new]')) openRegister();
      if (e.target.closest('[data-labels]')) { const l = list(); if (!l.length) toast('인쇄할 자산이 없습니다.', 'error'); else chooseSizeAndPrint(l); }
      const o = e.target.closest('[data-open]');
      if (o) openDetail(state.assets.find((a) => a.id === o.dataset.open));
      if (e.target.closest('[data-csv]')) downloadText('자산목록.csv', toCsv([
        { label: '자산ID', value: (a) => a.id }, { label: '제품', value: (a) => productLabel(a.productId) },
        { label: '모델코드', value: (a) => state.products.find((p) => p.id === a.productId)?.groupId || '' },
        { label: '상태', value: (a) => codeName('ASSET_STATUS', a.status) }, { label: '창고', value: (a) => warehouseLabel(a.warehouseId) },
        { label: '식별정보', value: (a) => a.identifier }, { label: '진행상태', value: (a) => a.state }, { label: '종료사유', value: (a) => a.closeReason },
        { label: '들어온경로', value: (a) => a.source }, { label: '등록일시', value: (a) => a.createdAt },
      ], list()));
    });
    unsubscribe = onStateChange(draw);
    // QR·링크로 들어온 경우: 그 자산 상세를 바로 엶
    const openId = params?.get?.('open');
    if (openId) { const a = state.assets.find((x) => x.id === openId); if (a) openDetail(a); else toast(`자산 ${openId}을(를) 찾지 못했습니다.`, 'error'); }
  },
  destroy() { unsubscribe?.(); unsubscribe = null; },
};
