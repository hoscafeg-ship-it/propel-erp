// ID 형식 도구. 순번 발급 자체는 잠금 안에서 dbService.nextSequence 가 담당합니다.
export function formatSeqId(prefix, n, width) {
  return `${prefix}${String(n).padStart(width, '0')}`;
}

/** 'P000123' → 123 (형식이 다르면 0) */
export function parseSeq(id, prefix) {
  const m = String(id || '').match(new RegExp(`^${prefix}(\\d+)$`));
  return m ? Number(m[1]) : 0;
}

export function uuid() {
  if (crypto.randomUUID) return crypto.randomUUID();
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (ch) => {
    const r = (Math.random() * 16) | 0;
    return (ch === 'x' ? r : (r & 0x3) | 0x8).toString(16);
  });
}

/** 로그·이력 ID: 시각 + 난수 (잠금 없이 발급, 충돌 가능성 무시할 수준) */
export function timeId(prefix) {
  const d = new Date();
  const p = (n, w = 2) => String(n).padStart(w, '0');
  return `${prefix}${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}${p(d.getMilliseconds(), 3)}${Math.random().toString(36).slice(2, 6).toUpperCase()}`;
}
