<template>
  <PageHeading :title="title" :description="descriptions[kind]">
    <ElButton :loading="loading" @click="load()">刷新</ElButton>
    <ElButton v-if="kind === 'grants' && auth.can('launchpad.grants.create')" type="primary" @click="openGrant()">授予订阅</ElButton>
  </PageHeading>
  <section class="page-panel">
    <ElAlert v-if="error" :title="error" type="error" :closable="false" show-icon />
    <ElForm inline class="business-filters" @submit.prevent="load(true)">
      <ElFormItem><ElInput v-model="query.q" clearable aria-label="搜索" :placeholder="kind === 'notifications' ? '搜索通知、订单、渠道或原因' : '搜索邮箱、编号或操作类型'" @clear="load(true)" /></ElFormItem>
      <ElFormItem v-if="options.length"><ElSelect v-model="query.state" aria-label="状态筛选" placeholder="全部状态" clearable style="width:160px" @change="load(true)"><ElOption v-for="item in options" :key="item[0]" :value="item[0]" :label="item[1]" /></ElSelect></ElFormItem>
      <ElFormItem><ElButton native-type="submit">查询</ElButton></ElFormItem>
    </ElForm>
    <div class="table-toolbar"><h2>{{ title }} <span class="count-pill">{{ total }}</span></h2></div>
    <PageTable :data="rows" :loading="loading" :page="query.page" :page-size="query.pageSize" :total="total" @page="query.page = $event; load()" @size="query.pageSize = $event; load(true)">
      <ElTableColumn v-if="kind !== 'notifications'" label="用户账户" min-width="220"><template #default="{ row }"><ElButton v-if="row.email && auth.can('launchpad.accounts.read')" link @click="openAccount(row.email)">{{ row.email }}</ElButton><span v-else>{{ row.email || '—' }}</span><small class="secondary">{{ row.id }}</small></template></ElTableColumn>
      <template v-if="kind === 'accounts'"><ElTableColumn label="状态" width="100"><template #default="{ row }"><StatusDot :positive="row.state === 'active'" :label="stateName(row.state)" /></template></ElTableColumn><ElTableColumn prop="seatsUsed" label="已用席位" width="100" /><ElTableColumn label="注册时间" min-width="160"><template #default="{ row }">{{ formatTime(row.createdAt) }}</template></ElTableColumn></template>
      <template v-if="kind === 'devices'"><ElTableColumn prop="name" label="设备名称" min-width="150" /><ElTableColumn label="状态" width="100"><template #default="{ row }">{{ row.state === 'active' ? '已绑定' : '已释放' }}</template></ElTableColumn><ElTableColumn label="最近授权刷新" min-width="160"><template #default="{ row }">{{ formatTime(row.lastSeenAt) }}</template></ElTableColumn></template>
      <template v-if="kind === 'grants'"><ElTableColumn label="周期 / 状态" min-width="140"><template #default="{ row }">{{ row.plan === 'annual' ? '年期' : '月期' }} · {{ grantState(row) }}</template></ElTableColumn><ElTableColumn label="覆盖时间" min-width="220"><template #default="{ row }">{{ formatTime(row.startsAt) }}<small class="secondary">至 {{ formatTime(row.endsAt) }}</small></template></ElTableColumn><ElTableColumn label="回退资格" width="110"><template #default="{ row }">{{ row.countsForFallback ? '计入' : '不计入' }}</template></ElTableColumn><ElTableColumn prop="operator" label="操作人" width="120" /><ElTableColumn prop="reason" label="原因" min-width="160" /></template>
      <template v-if="kind === 'audit'"><ElTableColumn prop="action" label="操作类型" min-width="180" /><ElTableColumn label="操作内容" min-width="300"><template #default="{ row }"><div class="audit-target">{{ row.target }}</div></template></ElTableColumn><ElTableColumn label="时间" min-width="160"><template #default="{ row }">{{ formatTime(row.at) }}</template></ElTableColumn></template>
      <template v-if="kind === 'orders'"><ElTableColumn label="订单 / 渠道" min-width="250"><template #default="{ row }">{{ row.merchantOrderId }}<small class="secondary">{{ row.provider }}</small></template></ElTableColumn><ElTableColumn label="金额" width="100"><template #default="{ row }">¥{{ (row.amountFen / 100).toFixed(2) }}</template></ElTableColumn><ElTableColumn label="状态" width="100"><template #default="{ row }">{{ stateName(row.state) }}</template></ElTableColumn><ElTableColumn label="创建时间" min-width="160"><template #default="{ row }">{{ formatTime(row.createdAt) }}</template></ElTableColumn></template>
      <template v-if="kind === 'notifications'"><ElTableColumn label="通知 / 商户订单" min-width="280"><template #default="{ row }">{{ row.id }}<small class="secondary">{{ row.merchantOrderId }}</small></template></ElTableColumn><ElTableColumn prop="provider" label="渠道" min-width="140" /><ElTableColumn label="类型" width="90"><template #default="{ row }">{{ row.type === 'paid' ? '付款' : '退款' }}</template></ElTableColumn><ElTableColumn label="状态" width="100"><template #default="{ row }">{{ stateName(row.state) }}</template></ElTableColumn><ElTableColumn prop="attempts" label="处理次数" width="95" /><ElTableColumn prop="reason" label="核查原因" min-width="160" /><ElTableColumn label="接收时间" min-width="160"><template #default="{ row }">{{ formatTime(row.receivedAt) }}</template></ElTableColumn></template>
      <ElTableColumn v-if="kind !== 'audit'" label="操作" width="170" fixed="right"><template #default="{ row }">
        <ElButton v-if="kind === 'accounts'" link @click="openAccount(row.email)">详情</ElButton>
        <ElButton v-if="kind === 'accounts' && auth.can('launchpad.accounts.state')" link @click="openAction('state', row)">{{ row.state === 'active' ? '停用账户' : '启用账户' }}</ElButton>
        <ElButton v-if="kind === 'devices' && auth.can('launchpad.devices.release')" link :disabled="row.state !== 'active'" @click="openAction('release', row)">释放席位</ElButton>
        <ElButton v-if="kind === 'grants' && auth.can('launchpad.grants.revoke')" link :disabled="row.state !== 'active'" @click="openAction('revoke', row)">撤销</ElButton>
        <ElButton v-if="['orders', 'notifications'].includes(kind)" link @click="openRecord(row.id)">详情</ElButton>
      </template></ElTableColumn>
    </PageTable>
  </section>
  <ElDrawer v-model="detailOpen" :title="detailKind === 'account' ? '用户详情' : '记录详情'" size="min(680px, 95vw)" @closed="detail = null; ++detailSequence">
    <div v-loading="detailBusy"><ElAlert v-if="detailError" :title="detailError" type="error" :closable="false" />
      <template v-if="detail && detailKind === 'account'">
        <h2>{{ detail.account.email }}</h2><p>{{ stateName(detail.account.state) }} · {{ accessName(detail.account.entitlement.access) }}</p>
        <ElDescriptions :column="1" border><ElDescriptionsItem label="账户编号">{{ detail.account.id }}</ElDescriptionsItem><ElDescriptionsItem label="设备席位">{{ detail.account.seatsUsed }} / {{ detail.account.seatLimit }}</ElDescriptionsItem><ElDescriptionsItem label="订阅至">{{ formatTime(detail.account.entitlement.subscription.endsAt) }}</ElDescriptionsItem><ElDescriptionsItem label="试用至">{{ formatTime(detail.account.entitlement.trial.endsAt) }}</ElDescriptionsItem><ElDescriptionsItem label="永久回退版本">{{ detail.account.entitlement.fallback.featureVersion || '—' }}</ElDescriptionsItem></ElDescriptions>
        <div class="detail-actions"><ElButton v-if="auth.can('launchpad.grants.create')" type="primary" @click="openGrant(detail.account.email)">授予订阅</ElButton><ElButton v-if="auth.can('launchpad.accounts.state')" @click="openAction('state', detail.account)">{{ detail.account.state === 'active' ? '停用账户' : '启用账户' }}</ElButton></div>
        <h3>授权设备</h3><ElEmpty v-if="!detail.account.devices.length" description="尚无授权设备" :image-size="60" /><div v-for="device in detail.account.devices" :key="device.id" class="detail-row"><div>{{ device.name }}<small class="secondary">{{ device.state === 'active' ? '已绑定' : '已释放' }} · {{ formatTime(device.lastSeenAt) }}</small></div><ElButton v-if="auth.can('launchpad.devices.release')" link :disabled="device.state !== 'active'" @click="openAction('release', device)">释放席位</ElButton></div>
        <h3>手动订阅 · 最近 100 条</h3><ElEmpty v-if="!detail.grants.length" description="暂无授予记录" :image-size="60" /><div v-for="item in detail.grants" :key="item.id" class="detail-row"><div>{{ item.plan === 'annual' ? '年期订阅' : '月期订阅' }} · {{ grantState(item) }}<small class="secondary">{{ formatTime(item.startsAt) }} — {{ formatTime(item.endsAt) }}</small><small class="secondary">{{ item.operator }} · {{ item.reason }}</small><small v-if="item.revokedAt" class="secondary">撤销：{{ item.revokedBy }} · {{ item.revokeReason }}</small></div><ElButton v-if="auth.can('launchpad.grants.revoke')" link :disabled="item.state !== 'active'" @click="openAction('revoke', { ...item, email: detail.account.email })">撤销</ElButton></div>
      </template>
      <ElDescriptions v-else-if="detail" :column="1" border><ElDescriptionsItem v-for="item in recordFields" :key="item.key" :label="item.label"><span class="break-value">{{ item.value }}</span></ElDescriptionsItem></ElDescriptions>
    </div>
  </ElDrawer>
  <ElDialog v-model="actionOpen" title="确认业务操作" width="min(480px, 95vw)" :close-on-click-modal="false" :before-close="done => { if (!saving) done(); }">
    <p>{{ action?.row.email || action?.row.name || action?.row.id }}</p><p class="muted">设备联网刷新后同步权益；旧离线凭据按原有效期处理。</p><ElAlert v-if="actionError" :title="actionError" type="error" :closable="false" /><ElInput v-model="reason" type="textarea" :rows="3" maxlength="300" show-word-limit aria-label="操作原因" placeholder="填写本次操作的原因" :disabled="saving" />
    <template #footer><ElButton :disabled="saving" @click="actionOpen = false">取消</ElButton><ElButton type="primary" :loading="saving" @click="confirmAction">确认操作</ElButton></template>
  </ElDialog>
  <ElDialog v-model="grantOpen" title="授予订阅" width="min(520px, 95vw)" :close-on-click-modal="false" :before-close="done => { if (!saving) done(); }">
    <ElAlert v-if="grantError" :title="grantError" type="error" :closable="false" /><ElForm label-position="top" :disabled="saving || grantLocked" @submit.prevent="createGrant">
      <ElFormItem label="账户邮箱"><ElInput v-model="grant.email" aria-label="账户邮箱" /></ElFormItem><ElFormItem label="订阅周期"><ElSelect v-model="grant.plan" aria-label="订阅周期"><ElOption label="一个自然月" value="monthly" /><ElOption label="一个自然年" value="annual" /></ElSelect></ElFormItem>
      <ElFormItem label="生效时间（留空立即生效）"><ElInput v-model="grant.startsAt" type="datetime-local" aria-label="生效时间" /></ElFormItem><ElFormItem><ElCheckbox v-model="grant.countsForFallback">计入永久回退资格</ElCheckbox></ElFormItem><ElFormItem label="授予原因"><ElInput v-model="grant.reason" type="textarea" placeholder="例如：用户体验测试" maxlength="300" /></ElFormItem>
    </ElForm><template #footer><ElButton :disabled="saving" @click="grantOpen = false">取消</ElButton><ElButton type="primary" :loading="saving" @click="createGrant">{{ grantLocked ? '沿用原编号重试' : '确认授予' }}</ElButton></template>
  </ElDialog>
</template>
<script setup lang="ts">
import { computed, onMounted, onBeforeUnmount, reactive, ref } from 'vue';
import { ElMessage } from 'element-plus';
import PageHeading from '@/components/PageHeading.vue'; import PageTable from '@/components/PageTable.vue'; import StatusDot from '@/components/StatusDot.vue';
import { api } from '@/api'; import { useAuth } from '@/store/auth'; import { formatTime } from '@/composables';
type Row = Record<string, any>;
const props = defineProps<{ kind: string }>(); const kind = props.kind; const auth = useAuth();
const titles: Record<string, string> = { accounts: '用户管理', devices: '设备管理', grants: '授权管理', audit: '操作记录', orders: '订单查询', notifications: '支付通知核查' };
const descriptions: Record<string, string> = { accounts: '查询已注册账户，查看权益、设备与手动订阅。', devices: '管理授权设备与席位；最近刷新时间不代表电脑实时在线。', grants: '管理手动订阅，保留授予和撤销记录。', audit: '查看账户活动、业务管理操作及原因。', orders: '查询原始订单、冻结报价和付款或退款状态。', notifications: '核查支付回执、处理状态和异常原因。' };
const title = titles[kind];
const stateName = (s: string) => ({ active: '正常', disabled: '已停用', pending: '待处理', paid: '已付款', closed: '已关闭', refunded: '已退款', applied: '已入账', review: '待核查', revoked: '已撤销' }[s] || s);
const accessName = (s: string) => ({ free: '免费版', trial: '试用中', subscription: '订阅中', fallback: '永久回退' }[s] || s);
const grantState = (row: Row) => row.state === 'revoked' ? '已撤销' : Date.parse(row.startsAt) > Date.now() ? '待生效' : Date.parse(row.endsAt) <= Date.now() ? '已到期' : '生效中';
const options = computed(() => ({ accounts: [['active', '正常'], ['disabled', '已停用']], devices: [['active', '已绑定'], ['released', '已释放']], grants: [['active', '未撤销'], ['revoked', '已撤销']], orders: [['pending', '待付款/待核对'], ['paid', '已付款'], ['closed', '已关闭'], ['refunded', '已退款']], notifications: [['pending', '待处理'], ['applied', '已入账'], ['review', '待核查']] }[kind] || []));
const query = reactive({ q: '', state: '', page: 1, pageSize: 20 }); const rows = ref<Row[]>([]), total = ref(0), loading = ref(false), error = ref(''); let controller: AbortController | undefined;
async function load(reset = false) { if (reset) query.page = 1; controller?.abort(); const current = new AbortController(); controller = current; loading.value = true; error.value = '';
  try { const result = await api<{ items: Row[]; total: number }>(`/launchpad/${kind}?` + new URLSearchParams(Object.entries(query).map(([k, v]) => [k, String(v)])), { signal: current.signal }); if (!current.signal.aborted) { rows.value = result.items; total.value = result.total; } }
  catch (e) { if (!current.signal.aborted) { rows.value = []; total.value = 0; error.value = e instanceof Error ? e.message : '查询失败'; } } finally { if (controller === current) loading.value = false; }
}
const detailOpen = ref(false), detailBusy = ref(false), detailError = ref(''), detail = ref<Row | null>(null), detailKind = ref('account'); let detailSequence = 0;
async function fetchDetail(path: string, type: string) { const sequence = ++detailSequence; detailOpen.value = true; detailKind.value = type; detail.value = null; detailError.value = ''; detailBusy.value = true;
  try { const result = await api<Row>(path); if (sequence === detailSequence) detail.value = result; } catch (e) { if (sequence === detailSequence) detailError.value = e instanceof Error ? e.message : '查询失败'; } finally { if (sequence === detailSequence) detailBusy.value = false; }
}
const openAccount = (email: string) => fetchDetail('/launchpad/accounts/detail?email=' + encodeURIComponent(email), 'account');
const openRecord = (id: string) => fetchDetail(`/launchpad/${kind}/${id}`, kind);
const recordFields = computed(() => { const labels: Record<string, string> = { id: '编号', email: '账户', accountId: '账户编号', provider: '渠道', merchantOrderId: '商户订单号', transactionId: '交易号', plan: '订阅周期', priceId: '价格规则', amountFen: '金额（分）', currency: '币种', status: '订单状态', state: '处理状态', createdAt: '创建时间', expiresAt: '支付截止', paidAt: '付款时间', startsAt: '覆盖开始', endsAt: '覆盖结束', closedAt: '关单时间', eventId: '事件号', type: '通知类型', receivedAt: '接收时间', updatedAt: '更新时间', attempts: '处理次数', retryAt: '下次处理', reason: '核查原因', orderId: '订单编号', recordReadable: '记录完整性', payload: '已验证回执事实' };
  return Object.entries(detail.value || {}).filter(([key]) => labels[key]).map(([key, value]) => ({ key, label: labels[key], value: value == null ? '—' : key === 'status' || key === 'state' ? stateName(value) : typeof value === 'object' ? JSON.stringify(value, null, 2) : String(value) })); });
const actionOpen = ref(false), action = ref<{ kind: string; row: Row } | null>(null), reason = ref(''), saving = ref(false), actionError = ref('');
function openAction(actionKind: string, row: Row) { action.value = { kind: actionKind, row }; reason.value = ''; actionError.value = ''; actionOpen.value = true; }
async function refresh() { await load(); if (detailOpen.value && detailKind.value === 'account' && detail.value) await openAccount(detail.value.account.email); }
async function confirmAction() { if (saving.value || !action.value) return; if (!reason.value.trim()) { actionError.value = '请填写操作原因'; return; } saving.value = true;
  const { kind: actionKind, row } = action.value; const path = actionKind === 'state' ? 'accounts/state' : actionKind === 'release' ? 'devices/release' : 'grants/revoke';
  const body = actionKind === 'state' ? { id: row.id, state: row.state === 'active' ? 'disabled' : 'active', reason: reason.value } : actionKind === 'release' ? { id: row.id, reason: reason.value } : { email: row.email, grantId: row.id, reason: reason.value };
  try { await api('/launchpad/' + path, { method: 'POST', body }); actionOpen.value = false; ElMessage.success('操作已完成'); await refresh(); } catch (e) { actionError.value = e instanceof Error ? e.message : '操作失败'; } finally { saving.value = false; }
}
const grantOpen = ref(false), grantLocked = ref(false), grantError = ref(''); const grant = reactive({ email: '', plan: 'monthly', startsAt: '', countsForFallback: false, reason: '' }); let grantPayload: Row | undefined;
function openGrant(email = '') { Object.assign(grant, { email, plan: 'monthly', startsAt: '', countsForFallback: false, reason: '' }); grantPayload = undefined; grantLocked.value = false; grantError.value = ''; grantOpen.value = true; }
async function createGrant() { if (saving.value) return; if (!grantPayload) { if (!grant.email.trim() || !grant.reason.trim()) { grantError.value = '请填写账户邮箱和原因'; return; } if (grant.startsAt && !Number.isFinite(new Date(grant.startsAt).getTime())) { grantError.value = '请选择有效时间'; return; }
    grantPayload = { email: grant.email.trim(), plan: grant.plan, countsForFallback: grant.countsForFallback, reason: grant.reason, requestId: crypto.randomUUID(), ...(grant.startsAt ? { startsAt: new Date(grant.startsAt).toISOString() } : {}) }; }
  saving.value = true; grantLocked.value = true; try { await api('/launchpad/grants/create', { method: 'POST', body: grantPayload }); grantOpen.value = false; ElMessage.success('订阅已授予'); await refresh(); } catch (e) { grantError.value = (e instanceof Error ? e.message : '授予失败') + '；重试会沿用本次授予编号。'; } finally { saving.value = false; }
}
onMounted(() => load()); onBeforeUnmount(() => { controller?.abort(); ++detailSequence; });
</script>
<style scoped>
.business-filters{padding-top:20px}.secondary{display:block;color:#66758a;font-size:12px;line-height:1.7;overflow-wrap:anywhere}.audit-target{white-space:pre-wrap;overflow-wrap:anywhere;max-height:160px;overflow:auto}.detail-row{display:flex;justify-content:space-between;gap:16px;padding:16px 0;border-bottom:1px solid #edf0f4}.detail-actions{display:flex;gap:12px;margin:24px 0}.break-value{white-space:pre-wrap;overflow-wrap:anywhere;font-variant-numeric:tabular-nums}h3{margin-top:28px}.business-filters :deep(.el-input){min-width:220px}
</style>
