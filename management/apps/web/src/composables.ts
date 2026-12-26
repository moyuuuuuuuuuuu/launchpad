import { onBeforeUnmount, onMounted, reactive, ref, type Ref } from 'vue';
import { ElMessage, ElMessageBox } from 'element-plus';
import { api } from './api';
import type { ListResult } from './types';
export function useList<T>(path: string) {
  const items = ref<T[]>([]) as Ref<T[]>;
  const total = ref(0); const loading = ref(false);
  const query = reactive({ page: 1, pageSize: 20, q: '', status: 'all', dateFrom: '', dateTo: '', tzOffset: new Date().getTimezoneOffset() });
  let controller: AbortController | undefined;
  async function load(reset = false) {
    if (reset) query.page = 1;
    controller?.abort(); const current = new AbortController(); controller = current;
    loading.value = true;
    try {
      const params = new URLSearchParams(Object.entries(query).filter(([, v]) => v !== '' && v != null).map(([k, v]) => [k, String(v)]));
      const result = await api<ListResult<T>>(`${path}?${params}`, { signal: current.signal });
      items.value = result.items; total.value = result.total;
      if (!items.value.length && query.page > 1) { query.page--; await load(); }
    } catch { /* 请求层负责提示；旧请求取消不覆盖新结果。 */ }
    finally { if (controller === current) loading.value = false; }
  }
  function reset() { Object.assign(query, { page: 1, pageSize: 20, q: '', status: 'all', dateFrom: '', dateTo: '' }); void load(); }
  onMounted(() => void load()); onBeforeUnmount(() => controller?.abort());
  return { items, total, loading, query, load, reset };
}
export async function confirmDelete(label: string, action: () => Promise<unknown>, success: () => Promise<unknown>) {
  try { await ElMessageBox.confirm(label, '请确认操作', { type: 'warning', confirmButtonText: '确认', cancelButtonText: '取消' }); }
  catch { return; }
  try { await action(); ElMessage.success('操作成功'); await success(); } catch { /* 请求层已提示 */ }
}
export function formatTime(value: string) {
  if (!value) return '—';
  const date = new Date(value.includes('T') ? value : value.replace(' ', 'T') + 'Z');
  return Number.isNaN(date.getTime()) ? value : new Intl.DateTimeFormat('zh-CN', { year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false }).format(date);
}
