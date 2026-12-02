// 하역일정: 구글 드라이브의 하역일정 엑셀(시트 = 일정 하나)을 읽어 보여 주고, 바뀌면 다시 읽어 새 시트·바뀐 줄을 표시합니다.
// 재고는 바꾸지 않습니다. "입고 초안 만들기"는 입고 화면에 품목만 넘깁니다.
import { state } from '../core/state.js';
import { escapeHtml, fmtNumber, dateString } from '../utils/formatter.js';
import { toast } from '../components/modal.js';
import { warehouseOptions } from '../components/formParts.js';
import { navigate } from '../core/router.js';
import { pickDriveFile } from '../components/drivePicker.js';
import {
  linkedFile, pickerApiKey, saveLinkedFile, savePickerApiKey, openDriveBook, openLocalBook, currentBook, readSchedule,
  hasChanged, sheetDate, newSheetNames, markSheetsSeen, diffAndRemember, toReceivingDraft, WATCH_MS,
} from '../services/unloadingService.js';

const WEEK = ['일', '월', '화', '수', '목', '금', '토'];
const dayLabel = (d) => { if (!d) return ''; const t = new Date(`${d}T00:00:00`); return Number.isNaN(t.getTime()) ? d : `${d.slice(5).replace('-', '/')} (${WEEK[t.getDay()]})`; };
const XLSX_MIME = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

let timer = null; let onVisible = null;
function stopWatch() { clearInterval(timer); timer = null; if (onVisible) document.removeEventListener('visibilitychange', onVisible); onVisible = null; }

export default {
  title: '하역일정',
  destroy: stopWatch,
  async render(el, params) {
    stopWatch();
    let sel = params?.get('sheet') || '';
    let fresh = []; // 이번에 처음 보는 시트
    let q = ''; let onlyUpcoming = true;
    const today = dateString();

    el.innerHTML = `
      <div class="page-head"><div><h2>하역일정</h2><p>구글 드라이브의 하역일정 엑셀을 읽어 보여 줍니다. 사진은 받지 않고 표만 읽으며, 재고는 바뀌지 않습니다.</p></div></div>
      <div data-conn></div>
      <div data-main></div>`;
    const conn = el.querySelector('[data-conn]');
    const main = el.querySelector('[data-main]');

    // ---------- 연결 상태 ----------
    function drawConn(errMsg = '') {
      const f = linkedFile(); const b = currentBook();
      if (state.demo) {
        conn.innerHTML = `<div class="card"><div class="card-body" style="display:flex;gap:10px;align-items:center;flex-wrap:wrap">
          <span class="td-sub" style="flex:1;min-width:240px">데모 모드에서는 구글 드라이브에 연결할 수 없습니다. 내 PC의 하역일정 엑셀로 화면을 확인해 보세요.${b ? ` · 열린 파일: <strong>${escapeHtml(b.info.name)}</strong>` : ''}</span>
          <label class="btn primary" style="cursor:pointer">내 PC 파일 열기<input type="file" accept=".xlsx" data-local hidden></label></div></div>`;
        return;
      }
      if (f && !errMsg) {
        conn.innerHTML = `<div class="card"><div class="card-body" style="display:flex;gap:10px;align-items:center;flex-wrap:wrap">
          <span style="flex:1;min-width:260px">연결된 파일: <strong>${escapeHtml(f.name)}</strong>
            <span class="td-sub">${b?.source === 'drive' ? ` · 마지막 수정 ${escapeHtml(String(b.info.modifiedTime).replace('T', ' ').slice(0, 16))} · ${Math.round(WATCH_MS / 60000)}분마다 바뀌었는지 확인` : b?.source === 'local' ? ` · 지금은 내 PC 파일(${escapeHtml(b.info.name)})을 보는 중` : ''}</span></span>
          <button class="btn" data-reload>다시 불러오기</button><button class="btn" data-pick>다른 파일 연결</button>
          <label class="btn" style="cursor:pointer">내 PC 파일 열기<input type="file" accept=".xlsx" data-local hidden></label></div></div>`;
        return;
      }
      conn.innerHTML = `<div class="card"><div class="card-head"><h3>하역일정 파일 연결</h3></div><div class="card-body">
        ${errMsg ? `<div class="notice error" style="margin-top:0">${escapeHtml(errMsg)}</div>` : ''}
        <ol class="td-sub" style="margin-top:0;line-height:1.9;padding-left:18px">
          <li>처음 한 번: Google Cloud 콘솔에서 <strong>Google Picker API</strong>를 사용 설정하고 <strong>API 키</strong>를 만들어 아래에 넣습니다 (방법은 담당자 안내 참고).</li>
          <li><strong>드라이브에서 파일 고르기</strong>로 하역일정 엑셀을 고릅니다. 보안상 직원 계정마다 한 번씩 골라야 열립니다.</li>
          <li>그다음부터는 이 화면을 열면 자동으로 읽고, 파일이 바뀌면 다시 읽습니다.</li>
        </ol>
        <div style="display:flex;gap:8px;flex-wrap:wrap;align-items:flex-end">
          <label class="field" style="flex:1;min-width:260px;margin:0"><span>API 키 (파일 선택용)</span><input class="input" data-apikey value="${escapeHtml(pickerApiKey())}" placeholder="AIza…" autocomplete="off"></label>
          <button class="btn primary" data-pick>드라이브에서 파일 고르기</button>
          <label class="btn" style="cursor:pointer">내 PC 파일 열기<input type="file" accept=".xlsx" data-local hidden></label>
        </div></div></div>`;
    }

    // ---------- 시트 목록 + 선택한 일정 ----------
    function listSheets() {
      const b = currentBook(); if (!b) return [];
      const withDate = b.sheets.filter((s) => !s.hidden).map((s, i) => ({ ...s, date: sheetDate(s.name), i }));
      withDate.sort((x, y) => (y.date || '').localeCompare(x.date || '') || x.i - y.i);
      return withDate;
    }
    const diffs = new Map(); // (파일 버전 + 시트) → 비교 결과: 화면을 다시 그려도 '바뀐 줄' 표시가 사라지지 않게
    function drawMain() {
      const b = currentBook();
      if (!b) { main.innerHTML = ''; return; }
      main.innerHTML = `<div class="split" style="grid-template-columns:minmax(220px,300px) minmax(0,1fr);align-items:start">
        <div class="card" data-listcard></div>
        <div data-detail><div class="loading"><div class="spinner"></div>시트를 읽는 중</div></div></div>`;
      drawList(); drawDetail();
    }
    function drawList(keepFocus = false) {
      const card = main.querySelector('[data-listcard]'); if (!card) return;
      const all = listSheets();
      const upcoming = all.filter((s) => s.date && s.date >= today);
      let shown = onlyUpcoming && upcoming.length ? upcoming : all;
      if (q) shown = all.filter((s) => s.name.toLowerCase().includes(q.toLowerCase()));
      if (!sel) sel = (upcoming.length ? upcoming[upcoming.length - 1] : all[0])?.name || '';
      card.innerHTML = `<div class="card-head"><h3>일정 ${fmtNumber(all.length)}개</h3>${fresh.length ? `<span class="chip info">새 일정 ${fresh.length}</span>` : ''}</div>
          <div class="card-body" style="padding-bottom:6px;display:flex;flex-direction:column;gap:8px">
            <input class="input" type="search" data-q value="${escapeHtml(q)}" placeholder="시트 이름 검색 (예: DWC100)">
            <label class="td-sub"><input type="checkbox" data-upcoming ${onlyUpcoming ? 'checked' : ''}> 오늘 이후 일정만 (${fmtNumber(upcoming.length)}개)</label>
          </div>
          <div style="max-height:620px;overflow:auto">${shown.map((s) => `<a href="#/unloading?sheet=${encodeURIComponent(s.name)}" data-sheet="${escapeHtml(s.name)}" class="list-row" style="display:flex;gap:8px;align-items:center;padding:9px 16px;text-decoration:none;color:inherit;${s.name === sel ? 'background:var(--brand-50,#E7F6EE);' : ''}">
              <div style="flex:1;min-width:0"><div class="td-main" style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${escapeHtml(s.name)}</div>
              <div class="td-sub">${escapeHtml(dayLabel(s.date) || '날짜 없음')}</div></div>
              ${fresh.includes(s.name) ? '<span class="chip info">새 일정</span>' : ''}${s.date === today ? '<span class="chip ok">오늘</span>' : s.date > today ? '<span class="chip warn">예정</span>' : ''}</a>`).join('') || '<div class="td-sub" style="padding:12px 16px">맞는 시트가 없습니다.</div>'}</div>`;
      if (keepFocus) { const i = card.querySelector('[data-q]'); i.focus(); i.setSelectionRange(i.value.length, i.value.length); }
    }

    async function drawDetail() {
      const box = main.querySelector('[data-detail]'); if (!box || !sel) return;
      const b = currentBook();
      let sc;
      try { sc = await readSchedule(sel); } catch (e) { box.innerHTML = `<div class="notice error">${escapeHtml(e.message)}</div>`; return; }
      const fileId = b.source === 'drive' ? b.info.id : `local:${b.info.name}`;
      const dk = `${b.key}|${sel}`;
      if (!diffs.has(dk)) { const d = diffAndRemember(fileId, sc); diffs.set(dk, { ...d, marks: Object.fromEntries(sc.items.map((i) => [i.row, i.change])) }); }
      const diff = diffs.get(dk);
      sc.items.forEach((i) => { i.change = diff.marks[i.row] || ''; });
      const changed = sc.items.filter((i) => i.change).length;
      const matched = sc.items.filter((i) => i.product).length;
      const total = sc.items.reduce((a, i) => a + (i.qty || 0), 0);
      const chip = (i) => (i.product ? `<span class="match ${/추정|일치|제품명/.test(i.method) && i.method !== '모델코드' ? 'm-guess' : 'm-dict'}">${escapeHtml(i.method)}</span> <strong>${escapeHtml(i.product.groupId)}</strong>`
        : i.candidates ? `<span class="match m-none" title="${escapeHtml(i.candidates.join(', '))}">후보 ${i.candidates.length}개 · 모델 확인</span>` : '<span class="match m-none">제품 없음</span>');
      box.innerHTML = `<div class="card"><div class="card-head" style="flex-wrap:wrap;gap:8px"><h3 style="margin:0">${escapeHtml(dayLabel(sc.date) || sel)}${sc.warehouse ? ` · ${escapeHtml(sc.warehouse.name)}` : ''}${sc.time ? ` · ${escapeHtml(sc.time)}` : ''}</h3>
          <span class="spacer"></span><span class="td-sub">${escapeHtml(sel)}</span></div>
        <div class="card-body">
          <div style="display:flex;gap:16px;flex-wrap:wrap;margin-bottom:10px">
            ${sc.container ? `<div><div class="td-sub">구성</div><strong>${escapeHtml(sc.container)}</strong></div>` : ''}
            <div><div class="td-sub">품목 · 수량</div><strong class="num">${fmtNumber(sc.items.length)}품목 · ${fmtNumber(total)}개</strong></div>
            ${sc.people.length ? `<div><div class="td-sub">하역 인원 ${sc.people.length}명</div>${sc.people.map((p) => `<span class="chip mute" style="margin:2px 4px 0 0">${escapeHtml(p)}</span>`).join('')}</div>` : ''}
          </div>
          ${changed || diff.removed.length ? `<div class="notice warn">지난번 본 뒤 바뀐 줄 ${changed}개${diff.removed.length ? ` · 빠진 줄: ${escapeHtml(diff.removed.join(', '))}` : ''} (노란 줄)</div>` : ''}
          ${sc.warnings.map((w) => `<div class="notice warn">${escapeHtml(w)}</div>`).join('')}
          ${sc.sections.map((s) => `<h4 style="margin:14px 0 6px">${escapeHtml(s.name || '품목')}${s.total != null ? ` <span class="td-sub">소계 ${fmtNumber(s.total)}</span>` : ''}</h4>
            <div class="table-wrap"><table class="data"><thead><tr><th>제품명</th><th>모델번호</th><th>찾은 제품</th><th class="r">수량</th><th class="r">카톤/팔레트</th><th>비고</th></tr></thead><tbody>
            ${s.items.map((i) => `<tr style="${i.change ? 'background:#FFF6DD' : ''}"><td>${escapeHtml(i.name)}${i.change === 'new' ? ' <span class="chip warn">추가</span>' : i.change === 'changed' ? ' <span class="chip warn">변경</span>' : ''}</td><td class="td-main">${escapeHtml(i.model)}</td><td>${chip(i)}</td>
              <td class="r num"><strong>${i.qty != null ? fmtNumber(i.qty) : escapeHtml(i.qtyRaw)}</strong></td><td class="r num">${escapeHtml(i.cartons)}</td><td class="td-sub">${escapeHtml(i.note)}</td></tr>`).join('')}
            </tbody></table></div>`).join('')}
          <div class="actions-bar" style="margin-top:12px">
            <span class="td-sub">제품을 찾은 품목 ${fmtNumber(matched)} / ${fmtNumber(sc.items.length)}${matched < sc.items.length ? ' · 못 찾은 품목은 입고 화면에서 직접 추가하세요' : ''}</span><span class="spacer"></span>
            <label class="field" style="min-width:140px;margin:0"><span>입고 창고</span><select class="input" data-wh>${warehouseOptions(sc.warehouse?.id)}</select></label>
            <button class="btn primary" data-draft ${matched ? '' : 'disabled'}>입고 초안 만들기</button>
          </div>
          <p class="td-sub" style="margin-bottom:0">입고 초안은 입고 화면에 품목을 채워 넣기만 합니다. 실제로 내린 수량을 확인하고 "입고 처리"를 눌러야 재고가 바뀝니다.</p>
        </div></div>`;
      box.querySelector('[data-draft]')?.addEventListener('click', () => {
        const r = toReceivingDraft(sc, box.querySelector('[data-wh]').value);
        if (r.skipped.length) toast(`제품을 못 찾았거나 수량이 없는 ${r.skipped.length}품목은 빼고 넘깁니다: ${r.skipped.map((i) => i.model || i.name).slice(0, 5).join(', ')}`, 'info');
        navigate('#/transactions?tab=in');
      });
    }

    // ---------- 열기 · 갱신 ----------
    async function load({ force = false, quiet = false } = {}) {
      if (!quiet) main.innerHTML = '<div class="loading"><div class="spinner"></div>하역일정 파일을 읽는 중 (사진은 받지 않습니다)</div>';
      try {
        const b = await openDriveBook({ force });
        fresh = newSheetNames(b.info.id, b.sheets); markSheetsSeen(b.info.id, b.sheets);
        drawConn(); drawMain();
        startWatch();
      } catch (e) {
        main.innerHTML = '';
        if (e.code === 'pick' || e.status === 404) drawConn(e.message);
        else { drawConn(); main.innerHTML = `<div class="notice error">${escapeHtml(e.message)}</div>`; }
      }
    }
    function startWatch() {
      if (timer) return;
      const check = async () => {
        try {
          if (await hasChanged()) { await load({ force: true, quiet: true }); toast(`하역일정 파일이 바뀌어 다시 읽었습니다${fresh.length ? ` (새 일정 ${fresh.length}개)` : ''}.`, 'success'); }
        } catch (e) { console.warn('하역일정 변경 확인 실패 (다음 확인 때 다시 시도)', e); }
      };
      timer = setInterval(check, WATCH_MS);
      onVisible = () => { if (document.visibilityState === 'visible') check(); };
      document.addEventListener('visibilitychange', onVisible);
    }

    el.addEventListener('click', async (e) => {
      if (e.target.closest('[data-reload]')) { load({ force: true }); return; }
      const pick = e.target.closest('[data-pick]');
      if (pick) {
        pick.disabled = true;
        try {
          const keyInput = el.querySelector('[data-apikey]');
          if (keyInput && keyInput.value.trim() !== pickerApiKey()) await savePickerApiKey(keyInput.value);
          const f = await pickDriveFile({ apiKey: pickerApiKey(), title: '하역일정 엑셀 파일 고르기', mimeTypes: XLSX_MIME });
          if (f) { await saveLinkedFile(f); toast(`${f.name}을(를) 연결했습니다.`, 'success'); sel = ''; await load({ force: true }); }
        } catch (err) { toast(err.message, 'error'); }
        pick.disabled = false;
        return;
      }
      const a = e.target.closest('[data-sheet]');
      if (a) { e.preventDefault(); sel = a.dataset.sheet; history.replaceState(null, '', `#/unloading?sheet=${encodeURIComponent(sel)}`); drawList(); main.querySelector('[data-detail]').innerHTML = '<div class="loading"><div class="spinner"></div>시트를 읽는 중</div>'; drawDetail(); }
    });
    el.addEventListener('change', async (e) => {
      if (e.target.matches('[data-local]')) {
        const file = e.target.files[0]; e.target.value = '';
        if (!file) return;
        stopWatch();
        main.innerHTML = '<div class="loading"><div class="spinner"></div>파일을 읽는 중 (사진은 건너뜁니다)</div>';
        try {
          const b = await openLocalBook(file);
          const id = `local:${b.info.name}`; fresh = newSheetNames(id, b.sheets); markSheetsSeen(id, b.sheets);
          sel = ''; drawConn(); drawMain();
        } catch (err) { main.innerHTML = `<div class="notice error">${escapeHtml(err.message)}</div>`; }
      }
      if (e.target.matches('[data-upcoming]')) { onlyUpcoming = e.target.checked; drawList(); }
    });
    el.addEventListener('input', (e) => { if (e.target.matches('[data-q]')) { q = e.target.value.trim(); drawList(true); } });

    drawConn();
    if (!state.demo && linkedFile()) await load();
    else if (currentBook()) { drawMain(); }
  },
};
