// 새 제품 등록 창 (입출고·재고이동 등에서 제품관리에 가지 않고 바로 등록)
import { state } from '../core/state.js';
import { escapeHtml } from '../utils/formatter.js';
import { resolve, rememberChoices } from '../services/dictionaryService.js';
import { quickCreateProducts } from '../services/productService.js';
import { toast, openModal } from './modal.js';
import { codeOptions } from './formParts.js';

/** 새 제품 등록 창. text: 입력했던 글자(모델코드·바코드·상품명). 등록되면 onCreated(제품) */
export function openNewProductDialog(text = '', onCreated = () => {}, { note = '입출고 화면에서 등록' } = {}) {
  const t = String(text || '').trim();
  const r = t ? resolve(t) : {};
  const isBarcode = /^\d{8,14}$/.test(t);
  const looksCode = !isBarcode && /^[A-Za-z0-9][A-Za-z0-9\-_.]{1,29}$/.test(t);
  const exists = (c) => state.products.some((p) => p.active !== 'N' && p.groupId === String(c || '').toUpperCase());
  // 이미 있는 코드는 미리 채우지 않음 (다른 모델인데 비슷한 코드로 추정된 경우)
  const code = [r.modelCode, looksCode ? t : ''].map((c) => String(c || '').toUpperCase()).find((c) => c && !exists(c)) || '';
  const name = !looksCode && !isBarcode ? t : '';
  const m = openModal({
    title: '새 제품 등록',
    body: `<div class="form-grid">
      <label class="field"><span>모델코드 *</span><input class="input" name="groupId" value="${escapeHtml(code)}" placeholder="예: DWC100L" autocomplete="off"></label>
      <label class="field"><span>바코드</span><input class="input" name="barcode" value="${escapeHtml(isBarcode ? t : '')}" inputmode="numeric" placeholder="없으면 비워 두세요"></label>
      <label class="field full"><span>제품명 *</span><input class="input" name="name" value="${escapeHtml(name)}" placeholder="예: [프로펠] 충전 예초기 DWC100L"></label>
      <label class="field"><span>브랜드</span><select class="input" name="brandCode">${codeOptions('BRAND', '')}</select></label>
      <label class="field"><span>분류</span><select class="input" name="categoryCode">${codeOptions('CATEGORY', '')}</select></label>
      <label class="field"><span>안전재고</span><input class="input" name="safetyStock" inputmode="numeric" placeholder="0"></label>
      ${name ? `<label class="field full" style="flex-direction:row;align-items:center;gap:6px"><input type="checkbox" name="remember" checked> "${escapeHtml(name.slice(0, 40))}"을(를) 제품사전에 기억 (다음부터 이 이름으로도 찾음)</label>` : ''}
    </div><p class="td-sub" style="margin:8px 0 0">등록하면 제품관리에도 그대로 들어가고 이 화면에 바로 쓰입니다. 나머지 정보는 나중에 제품관리에서 고칠 수 있습니다.</p>`,
    actions: [{ label: '취소' }, {
      label: '등록하고 추가', variant: 'primary', submit: true,
      onClick: async ({ body }) => {
        const v = (k) => body.querySelector(`[name=${k}]`)?.value.trim() || '';
        const item = { groupId: v('groupId').toUpperCase(), name: v('name'), brandCode: v('brandCode'), categoryCode: v('categoryCode'), barcode: v('barcode'), safetyStock: v('safetyStock') || '0' };
        item.kind = item.categoryCode === 'CT98' ? '악세사리' : '본제품';
        if (!item.groupId) throw new Error('모델코드를 입력해 주세요.');
        if (!item.name) throw new Error('제품명을 입력해 주세요.');
        const dup = state.products.find((p) => p.active !== 'N' && (p.groupId === item.groupId || p.name === item.name || (item.barcode && p.barcode === item.barcode)));
        if (dup) throw new Error(`이미 있는 제품입니다: ${dup.groupId} ${dup.name.slice(0, 40)}. 입력칸에 모델코드를 넣어 추가해 주세요.`);
        const res = await quickCreateProducts([item], { note });
        if (!res.created.length) throw new Error(res.errors.map((x) => x.msg).join(' ') || '등록하지 못했습니다.');
        const p = res.created[0];
        if (body.querySelector('[name=remember]')?.checked) {
          try { await rememberChoices([{ rawName: name, modelCode: p.groupId }], note); } catch (e) { console.warn('사전 기억 실패', e); }
        }
        onCreated(p);
        toast(`새 제품 ${p.groupId}을(를) 등록했습니다.`, 'success');
        return true;
      },
    }],
  });
  m.body?.querySelector?.(code ? '[name=name]' : '[name=groupId]')?.focus();
}

/**
 * 제품 입력칸 아래에 "목록에 없으면 ＋ 새 제품 등록" 버튼을 붙임.
 * 등록하면 입력칸에 새 모델코드를 넣고 input 이벤트를 보내서 그 화면의 "찾음" 표시가 바로 바뀜
 */
export function newProductLink(input, { note = '입력 화면에서 등록', onCreated = null, label = '목록에 없으면 ＋ 새 제품 등록' } = {}) {
  if (!input || input.dataset.newprodLinked) return;
  input.dataset.newprodLinked = '1';
  const btn = document.createElement('button');
  btn.type = 'button'; btn.className = 'link-btn newprod-link'; btn.textContent = label;
  btn.addEventListener('click', (e) => {
    e.preventDefault();
    openNewProductDialog(input.value, (p) => {
      input.value = p.groupId;
      input.dispatchEvent(new Event('input', { bubbles: true }));
      input.dispatchEvent(new Event('change', { bubbles: true }));
      onCreated?.(p);
    }, { note });
  });
  (input.closest('.field') || input.parentElement).append(btn);
}
