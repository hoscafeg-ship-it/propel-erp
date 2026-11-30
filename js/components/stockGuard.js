// 재고가 모자랄 때: 먼저 그대로 보내 보고, 재고 부족이면 직원에게 확인받은 뒤 마이너스 재고를 허용해 다시 처리
import { confirmDialog } from './modal.js';
import { ApiError } from '../services/api.js';

/** run(allowNegative) 를 실행. 재고 부족이면 확인 창 → 예이면 run(true) */
export async function allowingNegative(run) {
  try {
    return await run(false);
  } catch (e) {
    if (e.code !== 'stock') throw e;
    const list = (e.problems || []).slice(0, 12).join('\n');
    const more = (e.problems || []).length > 12 ? `\n외 ${e.problems.length - 12}건` : '';
    const ok = await confirmDialog(`재고가 모자라 처리하면 마이너스 재고가 됩니다.\n\n${list}${more}\n\n그래도 처리할까요? 나중에 입고나 재고조정으로 맞춰 주세요.`, { title: '재고 부족 확인', confirmLabel: '마이너스로 처리' });
    if (!ok) throw new ApiError('cancelled', '처리하지 않았습니다.');
    return run(true);
  }
}
