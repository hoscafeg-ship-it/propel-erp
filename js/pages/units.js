// 물건 추적 현황판: 반품·교환·AS·수리·대여·리퍼·중고·전시 물건이 지금 어느 단계에 있는지 칸별로
// 라벨(바코드·QR)을 찍거나 번호를 입력하면 그 물건 카드가 열림. 1분마다 자동으로 다시 읽음 (다른 사람이 처리한 것 반영)
import { escapeHtml, fmtNumber } from '../utils/formatter.js';
import { toast } from '../components/modal.js';
import { loadUnits, unitsLoadedAt, PHASES, productOf, daysSince } from '../services/unitService.js';
import { openUnit } from '../components/unitView.js';
import { kindChip } from '../components/formParts.js';

const REFRESH_MS = 60 * 1000;
const KIND_GROUPS = [['', '전체'], ['rma', '반품·교환'], ['AS', 'AS'], ['대여', '대여 장비'], ['asset', '리퍼·중고·전시']];
const groupOf = (u) => (u.kind === '대여' ? '대여' : u.kind === 'AS' ? 'AS' : u.rma ? 'rma' : 'asset');
const DONE_DAYS = 14; // 끝남 칸에는 최근 2주만

let timer = null; let onVisible = null; let tick = null;
let f = { kind: '', q: '' };

export default {
  title: '물건 추적',
  async render(el, params) {
    el.innerHTML = `
      <div class="page-head"><div><h2>물건 추적</h2><p>반품·수리·대여·리퍼 물건이 지금 어디서 무엇을 하고 있는지 봅니다. 라벨을 찍으면 그 물건의 흐름이 열립니다.</p></div>
        <div class="head-actions"><button class="btn primary" data-scan>카메라로 라벨 찍기</button><button class="btn" data-print title="카드 왼쪽 위 칸에서 고른 물건의 라벨(A4 한 장 = 한 개)">라벨 인쇄</button></div></div>
      <div class="card unit-bar">
        <form data-find class="unit-find"><input class="input" name="code" placeholder="라벨 번호 (R000123, A000045, 대여 품목코드…) 입력 또는 바코드 스캐너로 찍기" autocomplete="off"><button class="btn">열기</button></form>
        <div class="seg" data-kinds>${KIND_GROUPS.map(([k, l]) => `<button type="button" data-kind="${k}" aria-pressed="${f.kind === k}">${l}</button>`).join('')}</div>
        <input class="input unit-q" data-q placeholder="모델·고객·증상으로 거르기" value="${escapeHtml(f.q)}">
        <span class="unit-sync" data-sync></span><button class="btn sm" data-refresh>지금 새로고침</button><button class="btn sm" data-pickall title="지금 보이는 물건 모두 고르기 (라벨 인쇄용)">모두 선택</button><button class="btn sm" data-picknone>모두 해제</button>
      </div>
      <div data-board><div class="loading"><div class="spinner"></div>기록을 읽는 중</div></div>`;
    const board = el.querySelector('[data-board]');
    const focus = PHASES.some(([k]) => k === params?.get('phase')) ? params.get('phase') : '';
    const picked = new Set();
    let prev = null; // 이전 새로고침 때 상태 (바뀐 카드 표시용)
    let changed = new Set();
    let units = [];

    const syncText = () => {
      const at = unitsLoadedAt(); const box = el.querySelector('[data-sync]'); if (!box || !at) return;
      const s = Math.round((Date.now() - at.getTime()) / 1000);
      box.textContent = `${s < 60 ? `${s}초` : `${Math.floor(s / 60)}분`} 전 기준 · 1분마다 자동 갱신`;
    };
    const card = (u) => {
      const p = productOf(u);
      const stay = daysSince(u.last);
      return `<div class="unit-card ${changed.has(u.id) ? 'changed' : ''} ${u.late ? 'late' : ''}" data-open="${escapeHtml(u.id)}">
        <div class="uc-top"><label class="uc-pick" title="라벨 인쇄할 물건 고르기"><input type="checkbox" data-pick="${escapeHtml(u.id)}" ${picked.has(u.id) ? 'checked' : ''}></label>
          <b class="uc-id">${escapeHtml(u.id)}</b>${kindChip(u.rma || u.kind === '대여' ? u.kind : '자산')}
          ${changed.has(u.id) ? '<span class="chip danger">방금 바뀜</span>' : ''}</div>
        <div class="uc-model">${escapeHtml(p?.groupId || u.item?.model || u.title || '')}</div>
        <div class="uc-status">${escapeHtml(u.status)}</div>
        ${u.comp?.target && u.comp.label && !u.comp.done && u.rma?.status !== '취소' ? `<div class="uc-comp"><span class="chip ${u.comp.level}">${escapeHtml(u.comp.label)}</span></div>` : ''}
        <div class="uc-foot td-sub">${u.rma?.receiver ? `${escapeHtml(u.rma.receiver)} · ` : ''}${u.last ? `${stay ? `${stay}일째` : '오늘'}` : ''}</div>
      </div>`;
    };
    const match = (u) => {
      if (f.kind && groupOf(u) !== f.kind) return false;
      if (!f.q) return true;
      const p = productOf(u); const q = f.q.toLowerCase();
      return [u.id, u.status, u.title, p?.groupId, p?.name, u.rma?.receiver, u.rma?.mobile, u.rma?.orderNo, u.rma?.reason, u.item?.model, u.comp?.label, u.rma?.compAccidentNo, u.rma?.compCarrier, u.rma?.compTrackingNo, ...u.insps.map((x) => x.symptom)]
        .some((v) => String(v || '').toLowerCase().includes(q));
    };
    const draw = () => {
      const list = units.filter(match);
      board.innerHTML = `<div class="unit-board">${PHASES.map(([k, label, hint]) => {
        let col = list.filter((u) => u.phase === k);
        if (k === 'done') col = col.filter((u) => daysSince(u.last) <= DONE_DAYS);
        if (k === 'ready' && !f.kind && !f.q) col = col.filter((u) => u.kind !== '대여' || changed.has(u.id)); // 대기 중인 대여 장비는 '대여 장비'에서
        col.sort((a, b) => (b.late ? 1 : 0) - (a.late ? 1 : 0) || String(a.last).localeCompare(String(b.last)));
        return `<section class="unit-col ph-${k}${focus === k ? ' focus' : ''}" data-col="${k}"><header><b>${label}</b><span class="num">${fmtNumber(col.length)}</span><div class="td-sub">${k === 'done' ? `최근 ${DONE_DAYS}일` : hint}</div></header>
          <div class="unit-cards">${col.slice(0, 80).map(card).join('') || '<div class="td-sub unit-empty">없음</div>'}${col.length > 80 ? `<div class="td-sub unit-empty">외 ${fmtNumber(col.length - 80)}개 · 위에서 거르세요</div>` : ''}</div></section>`;
      }).join('')}</div>`;
      const pr = el.querySelector('[data-print]'); pr.textContent = picked.size ? `라벨 인쇄 (${picked.size}장)` : '라벨 인쇄';
      syncText();
    };
    const refresh = async (force) => {
      try {
        const c = await loadUnits(force);
        // 다른 사람이 처리해서 단계·상태가 바뀐 물건 표시
        const now = new Map(c.units.map((u) => [u.id, `${u.phase}|${u.status}`]));
        changed = prev ? new Set([...now].filter(([id, v]) => prev.has(id) && prev.get(id) !== v).map(([id]) => id)) : new Set();
        prev = now; units = c.units;
        draw();
      } catch (e) { board.innerHTML = `<div class="notice error">${escapeHtml(e.message)}</div>`; }
    };
    await refresh(true);

    // 자동 새로고침: 화면을 보고 있을 때만 (탭이 숨겨지면 쉼, 돌아오면 바로 한 번)
    timer = setInterval(() => { if (document.visibilityState === 'visible') refresh(true); }, REFRESH_MS);
    tick = setInterval(syncText, 5000);
    onVisible = () => { if (document.visibilityState === 'visible' && Date.now() - (unitsLoadedAt()?.getTime() || 0) > REFRESH_MS) refresh(true); };
    document.addEventListener('visibilitychange', onVisible);

    const scan = async () => {
      const { openScanner } = await import('../components/scanner.js');
      openScanner({ title: '라벨 찍기 (바코드·QR)', onCode: (code) => { setTimeout(() => open(code), 50); return '찾는 중…'; } });
    };
    const open = (code) => openUnit(code, { onChanged: () => refresh(true), onNext: scan });
    el.querySelector('[data-find]').addEventListener('submit', (e) => {
      e.preventDefault(); const v = e.target.elements.code.value.trim(); if (!v) return;
      e.target.elements.code.value = ''; open(v);
    });
    el.querySelector('[data-scan]').addEventListener('click', scan);
    el.querySelector('[data-refresh]').addEventListener('click', () => refresh(true));
    el.querySelector('[data-pickall]').addEventListener('click', () => { el.querySelectorAll('[data-pick]').forEach((c) => picked.add(c.dataset.pick)); draw(); });
    el.querySelector('[data-picknone]').addEventListener('click', () => { picked.clear(); draw(); });
    el.querySelector('[data-kinds]').addEventListener('click', (e) => {
      const b = e.target.closest('[data-kind]'); if (!b) return;
      f.kind = b.dataset.kind; el.querySelectorAll('[data-kind]').forEach((x) => x.setAttribute('aria-pressed', String(x === b))); draw();
    });
    el.querySelector('[data-q]').addEventListener('input', (e) => { f.q = e.target.value.trim(); draw(); });
    el.querySelector('[data-print]').addEventListener('click', async () => {
      const list = units.filter((u) => picked.has(u.id));
      if (!list.length) { toast('라벨을 인쇄할 물건을 카드 왼쪽 위 칸에서 고르세요. 한 개면 카드를 열어 "라벨 인쇄"를 눌러도 됩니다.', 'error'); return; }
      const { printUnitLabels } = await import('../components/unitLabel.js');
      await printUnitLabels(list);
    });
    board.addEventListener('click', (e) => {
      const pk = e.target.closest('[data-pick]');
      if (pk) { if (pk.checked) picked.add(pk.dataset.pick); else picked.delete(pk.dataset.pick); draw(); return; }
      if (e.target.closest('.uc-pick')) return;
      const c = e.target.closest('[data-open]'); if (c) open(c.dataset.open);
    });
    const id = params?.get('id');
    if (id) open(id);
    // 오늘 할 일에서 "검수 대기 3건" 등을 누르고 들어오면 그 칸을 강조하고 보여 줌
    if (focus) board.querySelector(`[data-col="${focus}"]`)?.scrollIntoView({ block: 'nearest', inline: 'center' });
  },
  destroy() {
    clearInterval(timer); clearInterval(tick); timer = null; tick = null;
    if (onVisible) document.removeEventListener('visibilitychange', onVisible); onVisible = null;
  },
};
