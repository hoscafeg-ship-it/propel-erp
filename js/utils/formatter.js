// 표시 형식 변환 도구
const pad = (n, w = 2) => String(n).padStart(w, '0');

export function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
}

export function fmtNumber(n) {
  return Number(n || 0).toLocaleString('ko-KR');
}

/** 날짜 → 'YYYY-MM-DD' (현지 시각 기준) */
export function dateString(d = new Date()) {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/** 현재 시각 → 'YYYY-MM-DD HH:mm:ss' (시트에 문자로 저장) */
export function nowString(d = new Date()) {
  return `${dateString(d)} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

/** 'YYYY-MM-DD HH:mm:ss' → 'MM.DD HH:mm' */
export function shortDateTime(s) {
  if (!s) return '';
  const m = String(s).match(/^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})/);
  return m ? `${m[2]}.${m[3]} ${m[4]}:${m[5]}` : String(s);
}

export function initials(nameOrEmail) {
  const s = String(nameOrEmail || '?').trim();
  return s.charAt(0).toUpperCase();
}

/** 연락처 비교용: 숫자만 (+82 → 0) */
export const phoneKey = (p) => {
  let d = String(p ?? '').replace(/\D/g, '');
  if (d.startsWith('82')) d = `0${d.slice(2)}`;
  return d;
};

/** 보기 좋게: 010-1234-5678, 0502-1234-5678, 02-123-4567 */
export function formatPhone(p) {
  const d = phoneKey(p);
  if (/^050\d{9}$/.test(d)) return `${d.slice(0, 4)}-${d.slice(4, 8)}-${d.slice(8)}`;
  if (/^01\d{8,9}$/.test(d)) return d.length === 10 ? `${d.slice(0, 3)}-${d.slice(3, 6)}-${d.slice(6)}` : `${d.slice(0, 3)}-${d.slice(3, 7)}-${d.slice(7)}`;
  if (/^02\d{7,8}$/.test(d)) return d.length === 9 ? `02-${d.slice(2, 5)}-${d.slice(5)}` : `02-${d.slice(2, 6)}-${d.slice(6)}`;
  if (/^0\d{9,10}$/.test(d)) return d.length === 10 ? `${d.slice(0, 3)}-${d.slice(3, 6)}-${d.slice(6)}` : `${d.slice(0, 3)}-${d.slice(3, 7)}-${d.slice(7)}`;
  return String(p ?? '').trim();
}

/** 주문 파일의 사람 이름 정리: 끝의 * 와 겹친 공백 제거 */
export const cleanPersonName = (n) => String(n ?? '').replace(/\*+$/, '').replace(/\s+/g, ' ').trim();
