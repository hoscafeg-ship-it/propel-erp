// 모달 창, 확인 창, 알림(토스트)
import { escapeHtml } from '../utils/formatter.js';

/**
 * openModal({ title, body, actions, wide })
 * actions: [{ label, variant: 'primary'|'danger', submit: true, onClick: async ({ body, close }) => false 면 닫지 않음 }]
 */
export function openModal({ title, body = '', actions = [{ label: '닫기' }], wide = false }) {
  const dlg = document.createElement('dialog');
  dlg.className = `modal${wide ? ' wide' : ''}`;
  dlg.innerHTML = `
    <form class="modal-form" novalidate>
      <header class="modal-head"><h2>${escapeHtml(title)}</h2><button type="button" class="icon-btn" data-close aria-label="닫기">×</button></header>
      <div class="modal-body"></div>
      <p class="modal-error" hidden></p>
      <footer class="modal-foot"></footer>
    </form>`;
  const bodyEl = dlg.querySelector('.modal-body');
  if (typeof body === 'string') bodyEl.innerHTML = body; else if (body) bodyEl.append(body);
  const errEl = dlg.querySelector('.modal-error');
  const foot = dlg.querySelector('.modal-foot');
  const buttons = [];
  let busy = false;

  const close = () => { if (dlg.open) dlg.close(); };
  const setError = (msg) => { errEl.textContent = msg || ''; errEl.hidden = !msg; };
  const setBusy = (on) => { busy = on; buttons.forEach((b) => { b.disabled = on; }); };

  async function run(action) {
    if (busy) return;
    if (!action.onClick) { close(); return; }
    setError('');
    setBusy(true);
    try {
      const result = await action.onClick({ body: bodyEl, close, setError });
      if (result !== false) close();
    } catch (e) {
      setError(e.message || String(e));
    } finally {
      if (dlg.open) setBusy(false);
    }
  }

  actions.forEach((a) => {
    const b = document.createElement('button');
    b.type = a.submit ? 'submit' : 'button';
    b.className = `btn ${a.variant || ''}`;
    b.textContent = a.label;
    if (!a.submit) b.addEventListener('click', () => run(a));
    foot.append(b);
    buttons.push(b);
  });
  dlg.querySelector('form').addEventListener('submit', (e) => {
    e.preventDefault();
    const a = actions.find((x) => x.submit);
    if (a) run(a);
  });
  dlg.querySelector('[data-close]').addEventListener('click', close);
  dlg.addEventListener('cancel', (e) => { if (busy) e.preventDefault(); });
  dlg.addEventListener('close', () => dlg.remove());
  document.body.append(dlg);
  dlg.showModal();
  // 처음 열 때: 글자 칸에만 커서 (라디오에 초록 테두리가 생겨 이미 고른 것처럼 보이지 않게). 휴대폰은 키보드가 바로 뜨지 않게 커서 없음
  const first = bodyEl.querySelector('[autofocus]') || bodyEl.querySelector('input:not([type=radio]):not([type=checkbox]):not([type=file]):not([type=hidden]), select, textarea');
  if (first && !document.body.classList.contains('mobile-mode') && (first.hasAttribute('autofocus') || !first.closest('.uv'))) first.focus(); // 물건 카드는 읽는 창이라 커서 없음
  else { dlg.tabIndex = -1; dlg.focus(); } // × 버튼에 초록 테두리가 생기지 않게 창 자체에
  return { dialog: dlg, body: bodyEl, close, setError };
}

export function confirmDialog(message, { title = '확인', confirmLabel = '확인', danger = false } = {}) {
  return new Promise((resolve) => {
    let answered = false;
    const m = openModal({
      title,
      body: `<p style="margin:0;white-space:pre-line">${escapeHtml(message)}</p>`,
      actions: [
        { label: '취소' },
        { label: confirmLabel, variant: danger ? 'danger' : 'primary', onClick: () => { answered = true; } },
      ],
    });
    m.dialog.addEventListener('close', () => resolve(answered));
  });
}

export function toast(message, type = '') {
  const box = document.getElementById('toasts');
  if (!box) return;
  const el = document.createElement('div');
  el.className = `toast ${type}`;
  el.textContent = message;
  box.append(el);
  setTimeout(() => el.remove(), type === 'error' ? 6000 : 3500);
}

/** 폼 필드 오류 표시: errors = { name: '...' } , 필드는 data-field 속성으로 찾음 */
export function showFieldErrors(root, errors = {}) {
  root.querySelectorAll('.field').forEach((f) => {
    f.classList.remove('invalid');
    f.querySelector('.err')?.remove();
  });
  Object.entries(errors).forEach(([key, msg]) => {
    const field = root.querySelector(`[data-field="${key}"]`);
    if (!field) return;
    field.classList.add('invalid');
    const p = document.createElement('span');
    p.className = 'err';
    p.textContent = msg;
    field.append(p);
  });
}
