// 입력값 검증 도구. 각 함수는 문제가 없으면 '' 를, 있으면 오류 문구를 돌려줍니다.
export const required = (v, label) => (String(v ?? '').trim() === '' ? `${label}을(를) 입력하세요.` : '');

export const maxLength = (v, max, label) => (String(v ?? '').length > max ? `${label}은(는) ${max}자 이하로 입력하세요.` : '');

export function nonNegativeInt(v, label) {
  const s = String(v ?? '').trim();
  if (s === '') return '';
  if (!/^\d+$/.test(s)) return `${label}은(는) 0 이상의 정수로 입력하세요.`;
  if (Number(s) > 1_000_000_000) return `${label}이(가) 너무 큽니다.`;
  return '';
}

export const oneOf = (v, list, label) => (list.includes(v) ? '' : `${label} 값이 올바르지 않습니다.`);

/** { field: [checks...] } → { field: '첫 번째 오류' } (오류 없으면 빈 객체) */
export function collectErrors(rules) {
  const errors = {};
  Object.entries(rules).forEach(([field, checks]) => {
    const msg = checks.find((m) => m);
    if (msg) errors[field] = msg;
  });
  return errors;
}

/** 시트에 저장하기 전 문자열 정리: 앞뒤 공백 제거, 줄바꿈 → 공백 */
export const clean = (v) => String(v ?? '').replace(/[\r\n]+/g, ' ').trim();
