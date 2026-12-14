// 데이터 테이블 + 페이지 나눔
import { escapeHtml } from '../utils/formatter.js';

/**
 * renderTable(container, { columns, rows, page, pageSize, onPage, empty, rowClass })
 * columns: [{ label, headHtml?: '머리칸 HTML (예: 모두 고르기 칸)', align: 'r', cls: '칸 class(선택)', html: (row) => '이미 escape 된 HTML' }]
 */
export function renderTable(container, { columns, rows, page = 1, pageSize = 50, onPage, empty = '데이터가 없습니다.', rowClass }) {
  const total = rows.length;
  const pages = Math.max(1, Math.ceil(total / pageSize));
  const cur = Math.min(Math.max(1, page), pages);
  const slice = rows.slice((cur - 1) * pageSize, cur * pageSize);

  if (!total) {
    container.innerHTML = `<div class="empty">${empty}</div>`;
    return;
  }
  container.innerHTML = `
    <div class="table-wrap"><table class="data">
      <thead><tr>${columns.map((c) => `<th class="${[c.align, c.cls].filter(Boolean).join(' ')}">${c.headHtml || escapeHtml(c.label)}</th>`).join('')}</tr></thead>
      <tbody>${slice.map((r) => `<tr class="${rowClass ? rowClass(r) : ''}">${columns.map((c) => `<td class="${[c.align, c.cls].filter(Boolean).join(' ')}">${c.html(r)}</td>`).join('')}</tr>`).join('')}</tbody>
    </table></div>
    ${pages > 1 ? `<div class="pager"><span>총 ${total.toLocaleString('ko-KR')}건 중 ${((cur - 1) * pageSize + 1).toLocaleString('ko-KR')}–${Math.min(cur * pageSize, total).toLocaleString('ko-KR')}</span>
      <div class="pages">
        <button class="btn sm" data-page="${cur - 1}" ${cur === 1 ? 'disabled' : ''}>이전</button>
        <span>${cur} / ${pages}</span>
        <button class="btn sm" data-page="${cur + 1}" ${cur === pages ? 'disabled' : ''}>다음</button>
      </div></div>` : `<div class="pager"><span>총 ${total.toLocaleString('ko-KR')}건</span></div>`}`;
  container.querySelectorAll('[data-page]').forEach((b) => b.addEventListener('click', () => onPage?.(Number(b.dataset.page))));
}
