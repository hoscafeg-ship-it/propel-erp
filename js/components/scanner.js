// 휴대폰 카메라 바코드 스캔
// 1순위: 브라우저 내장 BarcodeDetector (안드로이드 크롬 등)
// 2순위: ZXing 라이브러리 (아이폰 사파리 등 내장 기능이 없는 브라우저) — 필요할 때 jsdelivr에서 불러옴
// 카메라는 https 주소(GitHub Pages)나 localhost에서만 열립니다.
import { escapeHtml } from '../utils/formatter.js';

const ZXING_URL = 'https://cdn.jsdelivr.net/npm/@zxing/library@0.21.3/umd/index.min.js';
let zxingLoading = null;
function loadZxing() {
  if (window.ZXing) return Promise.resolve(window.ZXing);
  if (!zxingLoading) {
    zxingLoading = new Promise((resolve, reject) => {
      const s = document.createElement('script');
      s.src = ZXING_URL;
      s.onload = () => (window.ZXing ? resolve(window.ZXing) : reject(new Error('스캔 도구를 불러오지 못했습니다.')));
      s.onerror = () => { zxingLoading = null; reject(new Error('스캔 도구를 불러오지 못했습니다. 인터넷 연결을 확인해 주세요.')); };
      document.head.append(s);
    });
  }
  return zxingLoading;
}

const FORMATS = ['ean_13', 'ean_8', 'code_128', 'code_39', 'upc_a', 'upc_e', 'itf', 'qr_code'];

/**
 * 스캔 창 열기
 * opts: { title, continuous(연속 스캔), onCode(code) → 화면에 보여 줄 글(선택) }
 * 반환: { close }
 */
export function openScanner({ title = '바코드 스캔', continuous = false, onCode } = {}) {
  const wrap = document.createElement('div');
  wrap.className = 'scanner';
  wrap.innerHTML = `
    <div class="scanner-top"><strong>${escapeHtml(title)}</strong><button type="button" class="scanner-close" aria-label="닫기">✕</button></div>
    <div class="scanner-view"><video playsinline autoplay muted></video><div class="scanner-frame"></div></div>
    <div class="scanner-msg" data-msg>카메라를 켜는 중…</div>
    <div class="scanner-last" data-last></div>
    <form class="scanner-manual"><input class="input" placeholder="직접 입력 (바코드·모델코드)" autocomplete="off"><button class="btn" type="submit">입력</button></form>
    ${continuous ? '<button type="button" class="btn primary big scanner-done">다 찍었어요</button>' : ''}`;
  document.body.append(wrap);
  document.body.classList.add('scanning');
  const video = wrap.querySelector('video');
  const msg = (t, err = false) => { const el = wrap.querySelector('[data-msg]'); el.textContent = t; el.classList.toggle('err', err); };
  let stream = null; let timer = null; let reader = null; let closed = false;
  let last = ''; let lastAt = 0;

  const close = () => {
    if (closed) return; closed = true;
    clearInterval(timer);
    try { reader?.reset(); } catch { /* 무시 */ }
    stream?.getTracks().forEach((t) => t.stop());
    wrap.remove();
    document.body.classList.remove('scanning');
  };
  const hit = async (code) => {
    const c = String(code || '').trim();
    if (!c) return;
    const now = Date.now();
    if (c === last && now - lastAt < 1800) return; // 같은 바코드가 연달아 잡히는 것 막기
    last = c; lastAt = now;
    try { navigator.vibrate?.(60); } catch { /* 무시 */ }
    // onCode 가 글을 돌려주면 성공(✓), { ok: false, text } 면 실패(✕)
    const shown = await onCode?.(c);
    const fail = shown && typeof shown === 'object' && shown.ok === false;
    const text = typeof shown === 'object' ? shown?.text : shown;
    wrap.querySelector('[data-last]').innerHTML = text ? `<span class="${fail ? 'bad' : 'ok'}">${fail ? '✕' : '✓'}</span> ${escapeHtml(text)}` : `읽음: ${escapeHtml(c)}`;
    if (!continuous) close();
  };

  wrap.querySelector('.scanner-close').addEventListener('click', close);
  wrap.querySelector('.scanner-done')?.addEventListener('click', close);
  wrap.querySelector('.scanner-manual').addEventListener('submit', (e) => {
    e.preventDefault();
    const i = e.target.querySelector('input'); const v = i.value; i.value = '';
    last = ''; hit(v);
  });

  (async () => {
    if (!navigator.mediaDevices?.getUserMedia) { msg('이 브라우저는 카메라를 쓸 수 없습니다. 아래에 직접 입력하세요. (https 주소에서 열어야 카메라가 켜집니다)', true); return; }
    try {
      if ('BarcodeDetector' in window) {
        const supported = await window.BarcodeDetector.getSupportedFormats?.().catch(() => []) || [];
        const formats = FORMATS.filter((f) => !supported.length || supported.includes(f));
        const detector = new window.BarcodeDetector({ formats });
        stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: 'environment' } }, audio: false });
        if (closed) { stream.getTracks().forEach((t) => t.stop()); return; }
        video.srcObject = stream;
        await video.play().catch(() => {});
        msg('바코드를 네모 안에 맞춰 주세요');
        let busy = false;
        timer = setInterval(async () => {
          if (busy || closed || video.readyState < 2) return;
          busy = true;
          try { const found = await detector.detect(video); if (found[0]) await hit(found[0].rawValue); } catch { /* 다음 프레임 */ }
          busy = false;
        }, 250);
        return;
      }
      msg('스캔 도구를 불러오는 중…');
      const ZXing = await loadZxing();
      if (closed) return;
      reader = new ZXing.BrowserMultiFormatReader();
      await reader.decodeFromConstraints({ video: { facingMode: { ideal: 'environment' } } }, video, (result) => { if (result) hit(result.getText()); });
      msg('바코드를 네모 안에 맞춰 주세요');
    } catch (err) {
      const denied = /Permission|NotAllowed|denied/i.test(`${err.name} ${err.message}`);
      msg(denied ? '카메라 권한이 막혀 있습니다. 주소창의 자물쇠 아이콘 → 카메라 → 허용으로 바꾼 뒤 다시 여세요. 아래에 직접 입력할 수도 있습니다.' : `카메라를 열지 못했습니다 (${String(err.message).replace(/[.\s]+$/, '')}). 아래에 직접 입력하세요.`, true);
    }
  })();
  return { close };
}
