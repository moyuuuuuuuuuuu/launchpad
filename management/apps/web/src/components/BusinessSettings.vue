<template><section v-if="auth.can('launchpad.settings.read')" class="page-panel business-settings" v-loading="loading"><h2>订阅与价格</h2><p class="muted">价格用于后续新报价，已有订单保持原金额。配置价格不会开放支付。</p><ElAlert v-if="error" :title="error" type="error" :closable="false" /><ElForm v-if="data" label-position="top" :disabled="!auth.can('launchpad.settings.write') || saving" @submit.prevent="save">
  <ElFormItem label="月付价格（元）"><ElInput v-model="monthly" placeholder="留空表示尚未配置" aria-label="月付价格" style="max-width:300px" /></ElFormItem>
  <ElFormItem label="正式付费发布时间（本地时间）"><ElInput v-model="launchedAt" type="datetime-local" aria-label="正式付费发布时间" style="max-width:300px" /><div class="form-hint">留空表示尚未确定，保存时转换为 UTC。</div></ElFormItem>
  <ElDescriptions :column="1" border><ElDescriptionsItem label="年付价格">¥{{ (data.annualAmountFen / 100).toFixed(2) }}</ElDescriptionsItem><ElDescriptionsItem label="首发首次年付">¥{{ (data.launchAnnualAmountFen / 100).toFixed(2) }} · 发布起 {{ data.launchOfferDays }} 天</ElDescriptionsItem><ElDescriptionsItem label="试用天数">{{ data.trialDays }} 天</ElDescriptionsItem><ElDescriptionsItem label="每账户设备席位">{{ data.seatLimit }} 台</ElDescriptionsItem><ElDescriptionsItem label="最长离线授权">{{ data.maximumLeaseDays }} 天</ElDescriptionsItem><ElDescriptionsItem label="实际支付入口">{{ data.paymentsEnabled ? '已开启' : '未开启' }}</ElDescriptionsItem><ElDescriptionsItem label="生效配置版本">{{ data.version }}</ElDescriptionsItem></ElDescriptions>
  <p class="muted">年付与授权规则按当前产品规则展示。</p><ElFormItem v-if="auth.can('launchpad.settings.write')" label="修改原因"><ElInput v-model="reason" aria-label="配置修改原因" maxlength="300" placeholder="说明本次修改原因" style="max-width:620px" /></ElFormItem><ElButton v-if="auth.can('launchpad.settings.write')" type="primary" :loading="saving" native-type="submit">保存业务配置</ElButton><ElButton :disabled="saving" @click="load">重新加载</ElButton>
</ElForm></section></template>
<script setup lang="ts">
import { ref, onMounted } from 'vue'; import { ElMessage } from 'element-plus'; import { api, ApiError } from '@/api'; import { useAuth } from '@/store/auth';
const auth = useAuth(), data = ref<Record<string, any> | null>(null), monthly = ref(''), launchedAt = ref(''), reason = ref(''), loading = ref(false), saving = ref(false), error = ref('');
function populate(value: Record<string, any>) { data.value = value; monthly.value = value.monthlyAmountFen === null ? '' : (value.monthlyAmountFen / 100).toFixed(2); if (value.launchedAt) { const date = new Date(value.launchedAt); launchedAt.value = new Date(date.getTime() - date.getTimezoneOffset() * 60000).toISOString().slice(0, 19); } else launchedAt.value = ''; }
async function load() { if (!auth.can('launchpad.settings.read')) return; loading.value = true; error.value = ''; try { populate(await api('/launchpad/settings')); } catch (e) { error.value = e instanceof Error ? e.message : '配置读取失败'; } finally { loading.value = false; } }
async function save() { if (saving.value || !data.value) return; error.value = ''; const price = monthly.value.trim();
  if (price && !/^\d+(\.\d{1,2})?$/.test(price)) { error.value = '价格最多保留两位小数'; return; }
  const amount = price ? Math.round(Number(price) * 100) : null;
  if (amount !== null && (!Number.isSafeInteger(amount) || amount <= 0 || amount > 100000000)) { error.value = '请输入有效的正数价格'; return; }
  if (!reason.value.trim()) { error.value = '请填写修改原因'; return; }
  if (launchedAt.value && !Number.isFinite(new Date(launchedAt.value).getTime())) { error.value = '请选择有效时间'; return; }
  saving.value = true; try { populate(await api('/launchpad/settings/update', { method: 'POST', body: { version: data.value.version, monthlyAmountFen: amount, launchedAt: launchedAt.value ? new Date(launchedAt.value).toISOString() : null, reason: reason.value } })); reason.value = ''; ElMessage.success('业务配置已生效'); } catch (e) { error.value = e instanceof ApiError && e.status === 409 ? '配置已变化，请重新加载后再修改' : e instanceof Error ? e.message : '保存失败'; } finally { saving.value = false; }
} onMounted(load);
</script>
<style scoped>.business-settings{margin-top:24px}.business-settings h2{font-size:16px;margin:0 0 12px}.business-settings .el-form{margin-top:24px;max-width:700px}</style>
