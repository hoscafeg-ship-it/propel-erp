// ⑤ 재고이동: 출발 창고 → 도착 창고
import { state } from '../core/state.js';
import { allowingNegative } from '../components/stockGuard.js';
import { dateString } from '../utils/formatter.js';
import { toast } from '../components/modal.js';
import { createLineEditor } from '../components/lineEditor.js';
import { warehouseOptions } from '../components/formParts.js';
import { postTransfer } from '../services/transactionService.js';
import { uuid } from '../utils/idGenerator.js';
import { renderTxnHistory } from './transactions.js';
import { parseItemLine, parseRouteLine } from '../utils/lineParser.js';
import { resolve, rememberChoices, refreshCatalog } from '../services/dictionaryService.js';
import { openNewProductDialog } from '../components/newProduct.js';
import { escapeHtml, fmtNumber } from '../utils/formatter.js';

/** 창고 이름 찾기: 정확히 같거나, 이름이 포함되면 (예: '남도창고' → 남도) */
const findWarehouse = (name) => {
  // "창고"·띄어쓰기는 빼고 비교. 정확히 같은 이름이 먼저, 그다음 글자 수가 가장 가까운 이름
  // (예: "남도"는 "남도2창고"가 아니라 "남도"로, "남도2창고"는 "남도2창고"로)
  const norm = (v) => String(v || '').replace(/\s|창고/g, '');
  const t = norm(name);
  if (!t) return null;
  const list = state.warehouses.filter((w) => w.active !== 'N');
  const exact = list.find((w) => norm(w.name) === t);
  if (exact) return exact;
  const near = list.filter((w) => { const n = norm(w.name); return n && (t.includes(n) || n.includes(t)); })
    .sort((a, b) => Math.abs(norm(a.name).length - t.length) - Math.abs(norm(b.name).length - t.length));
  return near[0] || null;
};

/** 모델코드(또는 제품ID)로 제품 찾기: 대소문자·하이픈·공백 무시, 사용 중인 제품 우선 */
const compact = (v) => String(v || '').toUpperCase().replace(/[-_\s]/g, '');
const productByCode = (code) => {
  const c = compact(code);
  if (!c) return null;
  const hits = state.products.filter((p) => compact(p.groupId) === c || p.id === String(code).trim().toUpperCase());
  return hits.find((p) => p.active !== 'N') || hits[0] || null;
};

/** 품목 구성 요약값 (같은 품목·수량이면 같은 값): 고른 제품을 바꾼 뒤 다시 보내면 새 요청이 되게 */
const shortHash = (t) => { let h = 5381; for (let i = 0; i < t.length; i += 1) h = ((h * 33) ^ t.charCodeAt(i)) >>> 0; return h.toString(36); };

/** 붙여넣은 글 → 경로별 품목 */
function parseTransferText(text) {
  const groups = []; const errors = [];
  let cur = null;
  text.split(/\r?\n/).forEach((line, i) => {
    if (!line.trim()) return;
    const route = parseRouteLine(line);
    if (route) {
      const from = findWarehouse(route.from); const to = findWarehouse(route.to);
      if (!from || !to) { errors.push(`${i + 1}번째 줄: 창고 "${!from ? route.from : route.to}"을(를) 찾을 수 없습니다.`); cur = null; return; }
      if (from.id === to.id) { errors.push(`${i + 1}번째 줄: 출발과 도착 창고가 같습니다.`); cur = null; return; }
      cur = { from, to, items: [] }; groups.push(cur); return;
    }
    const item = parseItemLine(line);
    if (!cur) { errors.push(`${i + 1}번째 줄: 먼저 "석적>남도"처럼 경로를 적어 주세요.`); return; }
    const r = resolve(item.text);
    cur.items.push({ text: item.text, qty: item.qty, product: r.product, method: r.method, candidates: r.candidates });
  });
  return { groups, errors };
}

export default {
  title: '창고 이동',
  render(el) {
    const others = state.warehouses.filter((w) => w.active !== 'N' && w.isBase !== 'Y');
    el.innerHTML = `
      <div class="page-head"><div><h2>창고 이동</h2><p>출발 창고는 줄고 도착 창고는 늘어나는 한 거래로 기록됩니다.</p></div></div>
      <div class="card">
        <div class="card-body">
          <div class="form-row">
            <label class="field"><span>출발 창고</span><select class="input" name="from">${warehouseOptions()}</select></label>
            <label class="field"><span>도착 창고</span><select class="input" name="to">${warehouseOptions(others[0]?.id)}</select></label>
            <label class="field"><span>업무일자</span><input class="input" type="date" name="bizDate" value="${dateString()}"></label>
            <label class="field"><span>메모</span><input class="input" name="memo" maxlength="200" placeholder="이동 사유"></label>
          </div>
          <div data-lines></div>
        </div>
        <div class="actions-bar"><span class="spacer"></span><button class="btn" data-clear>비우기</button><button class="btn primary" data-post>이동 처리</button></div>
      </div>
      <div class="card"><div class="card-head"><h3>일괄 등록</h3></div><div class="card-body">
        <p style="margin-top:0">경로 줄 다음에 품목을 한 줄씩 적으세요. 경로를 여러 번 쓰면 경로마다 따로 이동합니다.</p>
        <textarea class="input orders" data-bulk placeholder="석적>남도&#10;rps-390 10개&#10;rh-0810 10개&#10;&#10;교성>대천&#10;PHWG190 2개"></textarea>
        <div style="margin-top:8px"><button class="btn" data-bulkcheck>확인하기</button></div>
        <datalist id="transfer-products">${state.products.filter((p) => p.active !== 'N' && p.groupId).map((p) => `<option value="${escapeHtml(p.groupId)}">${escapeHtml(p.name.slice(0, 50))}</option>`).join('')}</datalist>
        <div data-bulkresult></div>
      </div></div>
      <div data-history></div>`;
    const get = (n) => el.querySelector(`[name=${n}]`);
    const editor = createLineEditor({ getWarehouseId: () => get('from').value, stockLabel: '출발 창고 재고' });
    el.querySelector('[data-lines]').append(editor.el);
    get('from').addEventListener('change', () => editor.refresh());
    const history = renderTxnHistory(el.querySelector('[data-history]'), { kinds: ['TRF'], title: '이동 이력' });
    let requestId = uuid();
    el.querySelector('[data-clear]').addEventListener('click', () => editor.clear());
    // ---------- 일괄 등록 ----------
    let parsed = null;
    // 재전송 방지: 같은 글을 다시 확인해도 같은 요청 번호를 써서, 저장 직후 연결이 끊겨 다시 눌러도
    // 이미 기록된 경로는 한 번만 처리됨 (성공하면 새 번호)
    let bulkBatch = uuid(); let bulkText = null;
    const bulkBox = el.querySelector('[data-bulkresult]');
    const drawBulk = () => {
      const { groups, errors } = parsed;
      const stockAt = (pid, wid) => state.stock.find((x) => x.productId === pid && x.warehouseId === wid)?.qty || 0;
      // 후보가 여러 개면 고르는 상자, 못 찾았으면 모델코드 입력 칸 (고른 뒤에도 다시 바꿀 수 있음)
      const productCell = (it, g, gi, ii) => {
        const key = `${gi}:${ii}`;
        if (it.candidates) {
          const opts = it.candidates.map((code) => {
            const p = productByCode(code);
            const off = !p || p.active === 'N';
            const label = `${code}${p ? ` · ${g.from.name} 재고 ${fmtNumber(stockAt(p.id, g.from.id))}` : ''}${!p ? ' (제품 없음)' : p.active === 'N' ? ' (사용 중지)' : ''}`;
            return `<option value="${escapeHtml(code)}" ${off ? 'disabled' : ''} ${it.product && p && it.product.id === p.id ? 'selected' : ''}>${escapeHtml(label)}</option>`;
          }).join('');
          return `<span class="match ${it.product ? 'm-guess' : 'm-none'}">${it.product ? '직접 선택' : `후보 ${it.candidates.length}개 · 골라 주세요`}</span>
            <div style="display:flex;gap:6px;align-items:center;flex-wrap:wrap;margin-top:4px"><select class="input" style="max-width:340px" data-pick="${key}" aria-label="후보 선택"><option value="">— 후보 선택 —</option>${opts}</select>
            <button class="btn sm" type="button" data-edit="${key}">다른 코드</button><button class="btn sm" type="button" data-new="${key}">＋ 새 제품</button></div>`;
        }
        if (!it.product || it.typed) {
          return `<span class="match ${it.product ? 'm-guess' : 'm-none'}">${it.product ? '직접 입력' : '못 찾음 · 모델코드를 입력해 주세요'}</span>
            <div style="display:flex;gap:6px;align-items:center;margin-top:4px"><input class="input" style="max-width:220px" list="transfer-products" data-type="${key}" value="${escapeHtml(it.product ? it.product.groupId : '')}" placeholder="모델코드 입력" aria-label="모델코드 입력">
            <button class="btn sm" type="button" data-new="${key}">＋ 새 제품</button>
            ${it.product ? `<span class="td-sub">${escapeHtml(it.product.name.slice(0, 40))}</span>` : ''}</div>`;
        }
        const guess = it.method === '앞부분 일치' || /추정/.test(it.method);
        return `<span class="match ${guess ? 'm-guess' : 'm-dict'}">${escapeHtml(it.method)}</span> <strong>${escapeHtml(it.product.groupId)}</strong>
          <div class="td-sub">${escapeHtml(it.product.name.slice(0, 50))}</div>
          <div style="display:flex;gap:6px;margin-top:4px"><button class="btn sm" type="button" data-edit="${key}">✎ ${guess ? '맞는지 확인·바꾸기' : '바꾸기'}</button><button class="btn sm" type="button" data-new="${key}">＋ 새 제품</button></div>`;
      };
      const bad = groups.reduce((a, g) => a + g.items.filter((it) => !it.product).length, 0);
      const short = groups.reduce((a, g) => a + g.items.filter((it) => it.product && stockAt(it.product.id, g.from.id) < it.qty).length, 0);
      bulkBox.innerHTML = `${errors.map((x) => `<div class="notice error">${escapeHtml(x)}</div>`).join('')}
        ${groups.map((g, gi) => `<h3 class="section-title">${escapeHtml(g.from.name)} → ${escapeHtml(g.to.name)} (${g.items.length}품목)</h3>
          <div class="table-wrap"><table class="data"><thead><tr><th>입력</th><th>찾은 제품</th><th class="r">${escapeHtml(g.from.name)} 재고</th><th class="r">수량</th></tr></thead><tbody>
          ${g.items.map((it, ii) => `<tr><td>${escapeHtml(it.text)}</td><td>${productCell(it, g, gi, ii)}</td>
            <td class="r num ${it.product && stockAt(it.product.id, g.from.id) < it.qty ? 'diff-neg' : ''}">${it.product ? fmtNumber(stockAt(it.product.id, g.from.id)) : '–'}</td><td class="r num">${fmtNumber(it.qty)}</td></tr>`).join('')}
          </tbody></table></div>`).join('')}
        ${groups.length ? `<div class="actions-bar">${bad ? `<span class="chip danger">제품을 정하지 않은 품목 ${bad}개 (후보를 고르거나 모델코드를 입력해 주세요)</span>` : ''}${short ? `<span class="chip warn">재고 부족 ${short}개</span>` : ''}<span class="spacer"></span><button class="btn primary" data-bulkpost ${bad || errors.length ? 'disabled' : ''}>${groups.length}개 경로 이동 처리</button></div>` : ''}`;
    };
    el.querySelector('[data-bulkcheck]').addEventListener('click', async () => {
      const text = el.querySelector('[data-bulk]').value;
      try { await refreshCatalog(); } catch { /* 못 읽으면 이 컴퓨터의 사전으로 */ }
      if (bulkText !== null && text.trim() !== bulkText.trim()) bulkBatch = uuid(); // 내용을 바꿨으면 새 요청
      bulkText = text;
      parsed = parseTransferText(text); drawBulk();
    });
    bulkBox.addEventListener('change', (e) => {
      const t = e.target.closest('[data-pick], [data-type]');
      if (!t || !parsed) return;
      const [gi, ii] = (t.dataset.pick || t.dataset.type).split(':').map(Number);
      const it = parsed.groups[gi]?.items[ii];
      if (!it) return;
      const p = t.value.trim() ? productByCode(t.value) : null;
      if (t.dataset.type) {
        it.typed = true;
        if (t.value.trim() && (!p || p.active === 'N')) toast(`"${t.value.trim()}" ${p ? '제품은 사용 중지 상태입니다' : '모델코드를 찾을 수 없습니다'}. 목록에서 골라 주세요.`, 'error');
      }
      it.product = p && p.active !== 'N' ? p : null;
      it.method = it.product ? '직접 선택' : it.method;
      drawBulk();
    });
    bulkBox.addEventListener('click', async (e) => {
      const ed = e.target.closest('[data-edit], [data-new]');
      if (ed && parsed) {
        const [gi, ii] = (ed.dataset.edit || ed.dataset.new).split(':').map(Number);
        const it = parsed.groups[gi]?.items[ii];
        if (!it) return;
        if (ed.dataset.edit) { it.typed = true; it.candidates = null; drawBulk(); bulkBox.querySelector(`[data-type="${gi}:${ii}"]`)?.focus(); return; }
        openNewProductDialog(it.text, (p) => {
          it.product = p; it.typed = true; it.candidates = null; it.method = '새 제품'; it.learned = true;
          const dl = el.querySelector('#transfer-products');
          if (dl) dl.insertAdjacentHTML('beforeend', `<option value="${escapeHtml(p.groupId)}">${escapeHtml(p.name.slice(0, 50))}</option>`);
          drawBulk();
        }, { note: '재고이동 화면에서 등록' });
        return;
      }
      if (!e.target.closest('[data-bulkpost]')) return;
      e.target.disabled = true;
      const done = [];
      try {
        for (const [gi, g] of parsed.groups.entries()) {
          const items = []; g.items.forEach((it) => { const ex = items.find((x) => x.productId === it.product.id); if (ex) ex.qty += it.qty; else items.push({ productId: it.product.id, qty: it.qty }); });
          const res = await allowingNegative((neg) => postTransfer({ fromId: g.from.id, toId: g.to.id, items, bizDate: get('bizDate').value, memo: '일괄 등록', requestId: `${bulkBatch}-${gi}-${shortHash(items.map((x) => `${x.productId}:${x.qty}`).join(','))}`, allowNegative: neg }));
          done.push(`${g.from.name}→${g.to.name} ${res.txnId}${res.duplicate ? ' (이미 처리됨)' : ''}`);
        }
        // 직접 고르거나 바꾼 줄은 제품사전에 기억 → 다음부터 그 글자로 바로 찾음
        const learn = parsed.groups.flatMap((g) => g.items).filter((it) => (it.typed || it.method === '직접 선택') && !it.learned && it.product && it.text && it.text.toUpperCase() !== it.product.groupId)
          .map((it) => ({ rawName: it.text, modelCode: it.product.groupId }));
        let learned = 0;
        if (learn.length) { try { learned = await rememberChoices(learn, '재고이동 확인'); } catch (err) { console.warn('사전 기억 실패', err); } }
        toast(`이동 처리했습니다: ${done.join(', ')}${learned ? ` · 사전에 ${learned}건 기억` : ''}`, 'success');
        el.querySelector('[data-bulk]').value = ''; bulkBox.innerHTML = ''; parsed = null; bulkBatch = uuid(); bulkText = null;
        history.reload();
      } catch (err) {
        toast(`${done.length ? `${done.join(', ')} 처리 후 ` : ''}중단: ${err.message}`, 'error');
        e.target.disabled = false;
      }
    });

    el.querySelector('[data-post]').addEventListener('click', async (e) => {
      e.target.disabled = true;
      try {
        const res = await allowingNegative((neg) => postTransfer({ fromId: get('from').value, toId: get('to').value, items: editor.getItems(), bizDate: get('bizDate').value, memo: get('memo').value.trim(), requestId, allowNegative: neg }));
        toast(`이동 처리했습니다. 거래 ${res.txnId}`, 'success');
        editor.clear(); get('memo').value = ''; requestId = uuid();
        history.reload();
      } catch (err) { toast(err.message, 'error'); }
      finally { e.target.disabled = false; }
    });
  },
};
