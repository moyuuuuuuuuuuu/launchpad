<template>
  <PageHeading title="异常告警" description="查看本项目异常与邮件受理状态，同类问题自动合并通知。"><ElButton :loading="refreshing" @click="refresh">刷新</ElButton></PageHeading>
  <section class="page-panel exceptions-panel">
    <div class="exception-health" aria-label="告警运行状态">
      <StatusDot :positive="health.enabled && health.mail_ready" :label="health.enabled ? health.mail_ready ? '告警已启用' : '邮件通道未就绪' : '只收集，未启用邮件告警'" />
      <span>待处理 <strong>{{ statusCount('pending') + statusCount('sending') }}</strong></span><span>待确认 <strong>{{ statusCount('uncertain') }}</strong></span><span>失败 <strong>{{ statusCount('failed') }}</strong></span>
      <span>限流 / 丢弃 <strong>{{ health.throttled_count }} / {{ health.dropped_count }}</strong></span><span>最近受理 {{ formatTime(health.last_accepted_at ?? '') }}</span>
      <span>当前环境 {{ environmentNames[health.own_environment] ?? '—' }}</span>
    </div>
    <ElTabs v-model="tab">
      <ElTabPane label="异常记录" name="groups">
        <ListFilters v-model:q="query.q" v-model:status="query.status" :options="levelOptions" :loading="loading" placeholder="搜索错误码或摘要" @search="load(true)" @reset="resetGroups">
          <ElFormItem><ElSelect v-model="query.category" aria-label="异常类别"><ElOption label="全部类别" value="all" /><ElOption v-for="(name, key) in categoryNames" :key="key" :label="name" :value="key" /></ElSelect></ElFormItem>
        </ListFilters>
        <PageTable :data="items" :loading="loading" :page="query.page" :page-size="query.pageSize" :total="total" @page="query.page = $event; load()" @size="query.pageSize = $event; load(true)">
          <ElTableColumn label="异常" min-width="270"><template #default="{ row }"><div class="exception-title">{{ row.error_code }}</div><div class="muted">{{ row.message }}</div></template></ElTableColumn>
          <ElTableColumn label="来源" min-width="130"><template #default="{ row }">{{ sourceNames[row.source] }}</template></ElTableColumn>
          <ElTableColumn label="类别" min-width="130"><template #default="{ row }">{{ categoryNames[row.category] }}</template></ElTableColumn>
          <ElTableColumn label="等级" width="100"><template #default="{ row }"><StatusDot :positive="false" :label="levelNames[row.severity]" /></template></ElTableColumn>
          <ElTableColumn prop="total_count" label="发生次数" width="110" align="right" />
          <ElTableColumn label="最近发生" min-width="170"><template #default="{ row }">{{ formatTime(row.last_seen_at) }}</template></ElTableColumn>
          <ElTableColumn label="操作" width="80" fixed="right"><template #default="{ row }"><ElButton link @click="showGroup(row.id)">详情</ElButton></template></ElTableColumn>
        </PageTable>
      </ElTabPane>
      <ElTabPane label="通知记录" name="deliveries">
        <p class="muted">网关已受理表示发送请求已被接受，不代表邮件已送达。重试沿用原消息、原收件人与原幂等标识。</p>
        <ListFilters v-model:q="deliveryQuery.q" v-model:status="deliveryQuery.status" :options="deliveryOptions" :loading="deliveryLoading" placeholder="搜索失败码" @search="loadDeliveries(true)" @reset="resetDeliveries" />
        <PageTable :data="deliveries" :loading="deliveryLoading" :page="deliveryQuery.page" :page-size="deliveryQuery.pageSize" :total="deliveryTotal" @page="deliveryQuery.page = $event; loadDeliveries()" @size="deliveryQuery.pageSize = $event; loadDeliveries(true)">
          <ElTableColumn label="通知类型" min-width="110"><template #default="{ row }">{{ kindNames[row.kind] }}</template></ElTableColumn>
          <ElTableColumn label="状态" min-width="120"><template #default="{ row }"><StatusDot :positive="row.status === 'accepted'" :label="deliveryNames[row.status]" /></template></ElTableColumn>
          <ElTableColumn prop="attempts" label="尝试次数" width="100" align="right" /><ElTableColumn prop="last_error" label="失败码" min-width="160" />
          <ElTableColumn label="创建时间" min-width="170"><template #default="{ row }">{{ formatTime(row.created_at) }}</template></ElTableColumn>
          <ElTableColumn label="操作" min-width="140" fixed="right"><template #default="{ row }"><ElButton v-if="row.group_id" link @click="showGroup(row.group_id)">异常详情</ElButton><ElButton v-if="auth.can('exceptions.retry') && ['failed', 'uncertain'].includes(row.status)" link :disabled="retrying === row.id" @click="retry(row.id)">重试</ElButton></template></ElTableColumn>
        </PageTable>
      </ElTabPane>
      <ElTabPane v-if="auth.can('exceptions.configure')" label="告警设置" name="settings">
        <ElForm label-position="top" class="exception-form" @submit.prevent="saveSettings">
          <ElFormItem label="邮件告警"><ElSwitch v-model="settings.enabled" active-text="启用" /><div class="form-hint">仅生产环境通知。先在第三方配置中启用邮件网关；关闭后停止尚未发送的通知，正在发送的邮件可能已经受理。</div></ElFormItem>
          <ElFormItem label="固定收件邮箱"><ElInput v-model="recipients" type="textarea" :rows="3" placeholder="每行一个邮箱，最多 3 个" /><div class="form-hint">上报应用不能指定收件人。保存收件人不会自动启用告警。</div></ElFormItem>
          <ElFormItem label="后台访问地址"><ElInput v-model="settings.admin_url" placeholder="https://admin.example.com" /><div class="form-hint">邮件详情链接使用此 HTTPS 地址，打开后仍需登录并取得权限。</div></ElFormItem>
          <ElCollapse><ElCollapseItem title="安全摘要与诊断字段" name="advanced">
            <ElFormItem label="安全异常摘要"><ElInput v-model="templatesText" type="textarea" :rows="5" placeholder='{"dependency.payment_timeout":"支付服务调用超时"}' /><div class="form-hint">按错误码配置固定摘要（JSON 对象）。不要填入个人信息或密钥；未配置的错误使用类别通用摘要，原始异常文本不保存。</div></ElFormItem>
            <ElFormItem label="允许的诊断值"><ElInput v-model="contextText" type="textarea" :rows="4" placeholder='{"operation":["confirm_payment"],"dependency":["payment"]}' /><div class="form-hint">只接受 operation、dependency、task_type 及显式允许的值；retry_count 自动保留 0～1000 的整数。</div></ElFormItem>
          </ElCollapseItem></ElCollapse>
          <div class="exception-actions"><ElButton type="primary" native-type="submit" :loading="saving">保存告警设置</ElButton></div>
        </ElForm>
      </ElTabPane>
    </ElTabs>
  </section>
  <ElDialog v-model="detailOpen" title="异常详情" width="900px" :style="{ maxWidth: 'calc(100vw - 32px)' }">
    <div v-if="detail" class="exception-detail"><h3>{{ detail.group.error_code }}</h3><p>{{ detail.group.message }}</p><p class="muted">{{ categoryNames[detail.group.category] }} · {{ detail.group.app_id }} · {{ detail.group.environment }} · 累计 {{ detail.group.total_count }} 次</p><h4>最近事件（最多 50 条，已脱敏）</h4><pre>{{ JSON.stringify(detail.events, null, 2) }}</pre></div>
  </ElDialog>
</template>
<script setup lang="ts">
import { onMounted, reactive, ref } from 'vue';
import { useRoute } from 'vue-router';
import { ElMessage, ElMessageBox } from 'element-plus';
import PageHeading from '@/components/PageHeading.vue';
import StatusDot from '@/components/StatusDot.vue';
import ListFilters from '@/components/ListFilters.vue';
import PageTable from '@/components/PageTable.vue';
import { api } from '@/api';
import { formatTime, useList } from '@/composables';
import { useAuth } from '@/store/auth';
const auth = useAuth(), route = useRoute(), tab = ref('groups');
const categoryNames: Record<string, string> = { business: '业务异常', logic: '逻辑异常', third_party: '第三方服务异常', system: '系统异常', unknown: '未知异常' };
const sourceNames: Record<string, string> = { browser: '浏览器', server: '服务端', worker: '后台任务', host: '运行环境' };
const levelNames: Record<string, string> = { warning: '警告', error: '错误', fatal: '严重故障' };
const deliveryNames: Record<string, string> = { pending: '待处理', sending: '发送中', accepted: '网关已受理', uncertain: '结果待确认', failed: '失败 / 已暂停' };
const kindNames: Record<string, string> = { first: '首次告警', summary: '合并通知', escalation: '等级升级', digest: '小时摘要' };
const environmentNames: Record<string, string> = { production: '生产环境', staging: '预发布环境', development: '开发环境', test: '测试环境' };
const levelOptions = Object.entries(levelNames).map(([value, label]) => ({ value, label }));
const deliveryOptions = Object.entries(deliveryNames).map(([value, label]) => ({ value, label }));
interface Group extends Record<string, any> { id: string; category: string; app_id: string; environment: string; message: string; error_code: string; total_count: number }
interface Delivery extends Record<string, any> { id: string; status: string }
const { items, total, loading, query: baseQuery, load, reset } = useList<Group>('/exceptions');
const query = Object.assign(baseQuery, { category: 'all' });
const { items: deliveries, total: deliveryTotal, loading: deliveryLoading, query: deliveryQuery, load: loadDeliveries, reset: resetDeliveries } = useList<Delivery>('/exception-deliveries');
function resetGroups() { query.category = 'all'; reset(); }
const health = reactive({ enabled: false, mail_ready: false, own_environment: '', throttled_count: 0, dropped_count: 0, last_accepted_at: null as string | null, statuses: [] as { status: string; total: number }[] });
const statusCount = (name: string) => Number(health.statuses.find(s => s.status === name)?.total ?? 0);
const settings = reactive({ enabled: false, recipients: [] as string[], admin_url: '', message_templates: {} as Record<string, string>, context_values: {} as Record<string, string[]> });
const recipients = ref(''), templatesText = ref('{}'), contextText = ref('{}'), saving = ref(false), refreshing = ref(false), retrying = ref('');
const detailOpen = ref(false), detail = ref<{ group: Group; events: unknown[] }>();
async function loadHealth() { Object.assign(health, await api('/exceptions/status')); }
async function loadConfig() { if (!auth.can('exceptions.configure')) return; const value = await api<typeof settings>('/exception-settings'); Object.assign(settings, { enabled: value.enabled, recipients: value.recipients, admin_url: value.admin_url, message_templates: value.message_templates, context_values: value.context_values }); recipients.value = value.recipients.join('\n'); templatesText.value = JSON.stringify(value.message_templates, null, 2); contextText.value = JSON.stringify(value.context_values, null, 2); }
async function refresh() { refreshing.value = true; try { await Promise.all([loadHealth(), load(), loadDeliveries(), loadConfig()]); } catch { /* 请求层提示 */ } finally { refreshing.value = false; } }
onMounted(async () => { try { await Promise.all([loadHealth(), loadConfig()]); if (typeof route.query.group === 'string') await showGroup(route.query.group); } catch { /* 请求层提示 */ } });
async function showGroup(id: string) { try { detail.value = await api(`/exceptions/${encodeURIComponent(id)}`); detailOpen.value = true; } catch { /* 请求层提示 */ } }
async function saveSettings() { if (saving.value) return; let templates: Record<string, string>, context: Record<string, string[]>; try { templates = JSON.parse(templatesText.value); context = JSON.parse(contextText.value); } catch { ElMessage.error('安全摘要或诊断值不是有效 JSON'); return; } saving.value = true; try { await api('/exception-settings', { method: 'PUT', body: { enabled: settings.enabled, recipients: recipients.value.split(/[\n,，]/).map(s => s.trim()).filter(Boolean), admin_url: settings.admin_url.trim(), message_templates: templates, context_values: context } }); ElMessage.success('异常告警设置已保存'); await Promise.all([loadConfig(), loadHealth(), loadDeliveries()]); } catch { /* 请求层提示 */ } finally { saving.value = false; } }
async function retry(id: string) { try { await ElMessageBox.confirm('使用原收件人和原消息重新加入发送队列，可能实际发送邮件。', '重试异常通知', { confirmButtonText: '确认重试', cancelButtonText: '取消' }); } catch { return; } retrying.value = id; try { await api(`/exception-deliveries/${id}/retry`, { method: 'POST' }); ElMessage.success('已加入重试队列'); await Promise.all([loadDeliveries(), loadHealth()]); } catch { /* 请求层提示 */ } finally { retrying.value = ''; } }
</script>
<style scoped>
.exception-health{display:flex;align-items:center;gap:14px 24px;flex-wrap:wrap;padding-bottom:24px;margin-bottom:8px;color:var(--el-text-color-secondary);font-size:13px}.exception-health strong{font-weight:600;color:var(--el-text-color-primary);font-variant-numeric:tabular-nums}.exception-title{font-weight:600;overflow-wrap:anywhere}.exception-form{max-width:720px;padding:16px 0 24px}.exception-actions{margin-top:24px}.exception-detail pre{white-space:pre-wrap;overflow-wrap:anywhere;background:var(--el-fill-color-light);padding:16px;border-radius:4px;max-height:55vh;overflow:auto;font-size:12px}.exception-detail h4{margin-top:28px}@media(max-width:600px){.exception-health{gap:12px 16px}}
</style>
