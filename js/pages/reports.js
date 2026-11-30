// ⑨ 통계 및 리포트
import { state } from '../core/state.js';
import { escapeHtml, fmtNumber } from '../utils/formatter.js';
import { renderTable } from '../components/table.js';
import { dualBarChart, barList } from '../components/chart.js';
import { periodRange, PERIOD_OPTIONS, warehouseLabel } from '../components/formParts.js';
import { buildReport } from '../services/reportService.js';
import { warehouseTotals } from '../services/inventoryService.js';
import { codeName } from '../services/dbService.js';
import { toCsv, downloadText } from '../utils/exporter.js';

let period = '30';
let range = periodRange(period);

export default {
  title: '통계 및 리포트',
  async render(el) {
    el.innerHTML = `
      <div class="page-head"><div><h2>통계 및 리포트</h2><p>업무일자 기준이며, 취소된 거래는 통계에서 뺍니다.</p></div><span class="spacer"></span>
        <select class="input" name="period" style="width:auto">${PERIOD_OPTIONS.map(([k, l]) => `<option value="${k}" ${k === period ? 'selected' : ''}>${l}</option>`).join('')}<option value="custom" ${period === 'custom' ? 'selected' : ''}>직접 지정</option></select>
        <input class="input" type="date" name="from" value="${range[0]}" style="width:auto" aria-label="시작일">
        <input class="input" type="date" name="to" value="${range[1]}" style="width:auto" aria-label="종료일">
        <button class="btn" data-print>인쇄</button></div>
      <div data-report><div class="loading"><div class="spinner"></div>거래기록을 집계하는 중</div></div>`;
    const box = el.querySelector('[data-report]');

    async function load() {
      box.innerHTML = '<div class="loading"><div class="spinner"></div>거래기록을 집계하는 중</div>';
      try { draw(await buildReport(range[0], range[1])); } catch (e) { box.innerHTML = `<div class="notice error">${escapeHtml(e.message)}</div>`; }
    }

    function draw(r) {
      const prodCols = [
        { label: '모델코드', html: (x) => `<span class="td-main">${escapeHtml(x.product.groupId || x.product.id)}</span>`, csv: (x) => x.product.groupId },
        { label: '제품', html: (x) => escapeHtml(x.product.name.slice(0, 40)), csv: (x) => x.product.name },
        { label: '브랜드', html: (x) => escapeHtml(codeName('BRAND', x.product.brandCode)), csv: (x) => codeName('BRAND', x.product.brandCode) },
        { label: '입고', align: 'r', html: (x) => fmtNumber(x.inQty), csv: (x) => x.inQty },
        { label: '출고', align: 'r', html: (x) => `<strong>${fmtNumber(x.outQty)}</strong>`, csv: (x) => x.outQty },
        { label: '출고 건수', align: 'r', html: (x) => fmtNumber(x.outTx), csv: (x) => x.outTx },
      ];
      box.innerHTML = `
        <div class="kpis">
          <div class="card kpi"><div class="label">입고 수량</div><div class="value num">${fmtNumber(r.totals.inQty)}</div><div class="sub">${fmtNumber(r.totals.inTx)}건</div></div>
          <div class="card kpi"><div class="label">출고 수량</div><div class="value num">${fmtNumber(r.totals.outQty)}</div><div class="sub">${fmtNumber(r.totals.outTx)}건 · 하루 평균 ${fmtNumber(Math.round(r.totals.outTx / Math.max(1, r.daily.length)))}건</div></div>
          <div class="card kpi"><div class="label">거래 제품 수</div><div class="value num">${fmtNumber(r.productRows.length)}</div></div>
          <div class="card kpi"><div class="label">취소 거래</div><div class="value num">${fmtNumber(r.totals.cancelled)}</div></div>
          <div class="card kpi ${r.low.length ? 'alert' : ''}"><div class="label">안전재고 미달</div><div class="value num">${fmtNumber(r.low.length)}</div><div class="sub">현재 기준</div></div>
        </div>
        <div class="card"><div class="card-head"><h3>기간별 입출고 (일별 수량)</h3><span class="spacer"></span><button class="btn sm" data-csv="daily">엑셀</button></div><div class="card-body">${dualBarChart(r.daily.map((d) => ({ label: d.date.slice(5).replace('-', '/'), a: d.inQty, b: d.outQty })))}</div></div>
        <div class="card"><div class="card-head"><h3>상호별 출고</h3><span class="spacer"></span><button class="btn sm" data-csv="company">엑셀</button></div>
          <div class="table-wrap"><table class="data"><thead><tr><th>상호</th><th class="r">출고 수량</th><th class="r">출고 건수</th><th style="width:45%"></th></tr></thead><tbody>
          ${r.byCompany.map((c) => `<tr><td class="td-main">${escapeHtml(c.name)}</td><td class="r num">${fmtNumber(c.qty)}</td><td class="r num">${fmtNumber(c.tx)}</td><td><span class="bar-track" style="display:block"><b style="width:${(c.qty / Math.max(1, ...r.byCompany.map((x) => x.qty))) * 100}%"></b></span></td></tr>`).join('') || '<tr><td colspan="4" class="td-sub">출고가 없습니다.</td></tr>'}
          </tbody></table></div></div>
        <div class="grid-2">
          <div class="card"><div class="card-head"><h3>제품별 출고량</h3><span class="spacer"></span><button class="btn sm" data-csv="product">엑셀</button></div><div data-products></div></div>
          <div class="card"><div class="card-head"><h3>출고 유형</h3></div><div class="card-body">${r.byType.length ? barList(r.byType.map((t) => ({ label: t.name.replace(' 출고', ''), value: t.qty }))) : '<p class="td-sub">출고가 없습니다.</p>'}</div>
            <div class="card-head"><h3>월별 재고 변동</h3><span class="spacer"></span><button class="btn sm" data-csv="monthly">엑셀</button></div>
            <div class="table-wrap"><table class="data"><thead><tr><th>월</th><th class="r">입고</th><th class="r">출고</th><th class="r">순증감</th><th class="r">월말 재고</th></tr></thead><tbody>
              ${r.monthly.map((m) => `<tr><td>${escapeHtml(m.month)}</td><td class="r num">${fmtNumber(m.inQty)}</td><td class="r num">${fmtNumber(m.outQty)}</td><td class="r num ${m.net > 0 ? 'diff-pos' : m.net < 0 ? 'diff-neg' : ''}">${m.net > 0 ? '+' : ''}${fmtNumber(m.net)}</td><td class="r num">${fmtNumber(m.endStock)}</td></tr>`).join('') || '<tr><td colspan="5" class="td-sub">자료 없음</td></tr>'}
            </tbody></table></div></div>
        </div>
        <div class="split">
          <div class="card"><div class="card-head"><h3>창고별 재고</h3><span class="spacer"></span><button class="btn sm" data-csv="warehouse">엑셀</button></div><div class="card-body">${barList(warehouseTotals().filter((w) => w.warehouse.active !== 'N' || w.qty).map((w) => ({ label: w.warehouse.name, value: w.qty, sub: `${w.items}품목` })))}</div></div>
          <div class="card"><div class="card-head"><h3>브랜드별 재고</h3><span class="spacer"></span><button class="btn sm" data-csv="brand">엑셀</button></div><div class="card-body">${barList(r.brandStock.filter((b) => b.qty).map((b) => ({ label: b.name, value: b.qty, sub: `${b.items}품목` })))}</div></div>
        </div>
        <div class="split">
          <div class="card"><div class="card-head"><h3>분류별 재고</h3></div><div class="card-body">${barList(r.categoryStock.filter((c) => c.qty).slice(0, 12).map((c) => ({ label: c.name.slice(0, 6), value: c.qty, sub: `${c.items}품목` })))}</div></div>
          <div class="card"><div class="card-head"><h3>안전재고 미달 현황</h3><span class="spacer"></span><button class="btn sm" data-csv="low">엑셀</button></div>
            <div class="table-wrap"><table class="data"><thead><tr><th>제품</th><th class="r">전체 / 안전</th><th class="r">기준창고 / 안전</th></tr></thead><tbody>
              ${r.low.slice(0, 15).map(({ product: p, status: s }) => `<tr><td>${escapeHtml(p.groupId || p.id)}<div class="td-sub">${escapeHtml(p.name.slice(0, 30))}</div></td><td class="r num ${s.totalLow ? 'diff-neg' : ''}">${fmtNumber(s.total)} / ${fmtNumber(p.safetyStock)}</td><td class="r num ${s.baseLow ? 'diff-neg' : ''}">${fmtNumber(s.base)} / ${fmtNumber(p.baseSafetyStock)}</td></tr>`).join('') || '<tr><td colspan="3" class="td-sub">미달 제품이 없습니다.</td></tr>'}
            </tbody></table></div>${r.low.length > 15 ? `<p class="td-sub" style="padding:0 18px">외 ${r.low.length - 15}개는 엑셀로 확인하세요.</p>` : ''}</div>
        </div>`;
      let page = 1;
      const drawProducts = () => renderTable(box.querySelector('[data-products]'), { rows: r.productRows, page, pageSize: 15, onPage: (n) => { page = n; drawProducts(); }, columns: prodCols, empty: '이 기간에 거래한 제품이 없습니다.' });
      drawProducts();
      box.onclick = (e) => {
        const b = e.target.closest('[data-csv]');
        if (!b) return;
        const tag = `${r.from}_${r.to}`;
        const save = (name, cols, rows) => downloadText(`${name}_${tag}.csv`, toCsv(cols, rows));
        if (b.dataset.csv === 'company') save('상호별출고', [{ label: '상호', value: (c) => c.name }, { label: '출고수량', value: (c) => c.qty }, { label: '출고건수', value: (c) => c.tx }], r.byCompany);
        if (b.dataset.csv === 'daily') save('일별입출고', [{ label: '일자', value: (d) => d.date }, { label: '입고수량', value: (d) => d.inQty }, { label: '입고건수', value: (d) => d.inTx }, { label: '출고수량', value: (d) => d.outQty }, { label: '출고건수', value: (d) => d.outTx }], r.daily);
        if (b.dataset.csv === 'product') save('제품별입출고', prodCols.map((c) => ({ label: c.label, value: c.csv })), r.productRows);
        if (b.dataset.csv === 'monthly') save('월별재고변동', [{ label: '월', value: (m) => m.month }, { label: '입고', value: (m) => m.inQty }, { label: '출고', value: (m) => m.outQty }, { label: '순증감', value: (m) => m.net }, { label: '월말재고', value: (m) => m.endStock }], r.monthly);
        if (b.dataset.csv === 'warehouse') save('창고별재고', [{ label: '창고', value: (w) => w.warehouse.name }, { label: '수량', value: (w) => w.qty }, { label: '품목수', value: (w) => w.items }], warehouseTotals());
        if (b.dataset.csv === 'brand') save('브랜드별재고', [{ label: '브랜드', value: (x) => x.name }, { label: '수량', value: (x) => x.qty }, { label: '품목수', value: (x) => x.items }], r.brandStock);
        if (b.dataset.csv === 'low') save('안전재고미달', [{ label: '모델코드', value: (x) => x.product.groupId }, { label: '제품', value: (x) => x.product.name }, { label: '전체재고', value: (x) => x.status.total }, { label: '안전재고', value: (x) => x.product.safetyStock }, { label: '기준창고재고', value: (x) => x.status.base }, { label: '기준창고안전재고', value: (x) => x.product.baseSafetyStock }], r.low);
      };
    }

    el.querySelector('.page-head').addEventListener('change', (e) => {
      const { name, value } = e.target;
      if (name === 'period' && value !== 'custom') { period = value; range = periodRange(value); el.querySelector('[name=from]').value = range[0]; el.querySelector('[name=to]').value = range[1]; load(); }
      if (name === 'from' || name === 'to') { period = 'custom'; el.querySelector('[name=period]').value = 'custom'; range = [el.querySelector('[name=from]').value, el.querySelector('[name=to]').value]; if (range[0] && range[1] && range[0] <= range[1]) load(); }
    });
    el.querySelector('[data-print]').addEventListener('click', () => window.print());
    load();
  },
};
