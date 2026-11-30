// 해시 기반 라우터: #/products?q=abc
const routes = new Map();
let outlet = null;
let current = null;
let onChange = null;
let fallback = '/dashboard';

export function defineRoute(path, page) { routes.set(path, page); }

export function parseHash() {
  const raw = location.hash.replace(/^#/, '') || fallback;
  const [path, qs] = raw.split('?');
  return { path, params: new URLSearchParams(qs || '') };
}

export function startRouter(el, { defaultPath, onRouteChange } = {}) {
  outlet = el;
  onChange = onRouteChange;
  if (defaultPath) fallback = defaultPath;
  window.addEventListener('hashchange', render);
  render();
}

export function stopRouter() { window.removeEventListener('hashchange', render); current?.destroy?.(); current = null; }

export function navigate(hash) {
  if (location.hash === hash) render();
  else location.hash = hash;
}

export function refreshRoute() { render(); }

async function render() {
  if (!outlet) return;
  const { path, params } = parseHash();
  const page = routes.get(path) || routes.get(fallback);
  current?.destroy?.();
  current = page;
  onChange?.(path, page);
  // 화면마다 새 컨테이너를 만들어 이전 화면의 이벤트가 남지 않게 함
  const view = document.createElement('div');
  outlet.replaceChildren(view);
  window.scrollTo(0, 0);
  try {
    await page.render(view, params);
  } catch (e) {
    console.error(e);
    outlet.innerHTML = `<div class="notice error"><strong>화면을 불러오지 못했습니다.</strong><br>${String(e.message || e).replace(/[<>&]/g, '')}</div>`;
  }
}
