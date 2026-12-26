<template>
  <section v-if="auth.can('settings.read')" class="page-panel session-settings" v-loading="loading">
    <h2>登录与会话</h2>
    <p class="muted">管理后台管理员每次登录后的有效时长。</p>
    <ElAlert v-if="error" :title="error" type="error" :closable="false" show-icon />
    <ElForm v-if="ready" label-position="top" :disabled="!auth.can('settings.write') || saving" @submit.prevent="save">
      <ElFormItem label="登录有效期（小时）">
        <ElInputNumber v-model="hours" :min="1" :max="72" :precision="0" :step="1" aria-label="登录有效期（小时）" />
        <div class="form-hint">可设置 1–72 小时。保存后对新登录生效，已有会话保持原到期时间；如需立即退出，请到在线会话撤销。</div>
      </ElFormItem>
      <ElButton v-if="auth.can('settings.write')" type="primary" native-type="submit" :loading="saving">保存登录设置</ElButton>
      <ElButton :disabled="saving" @click="load">重新加载登录设置</ElButton>
    </ElForm>
  </section>
</template>
<script setup lang="ts">
import { onMounted, ref } from 'vue';
import { ElMessage } from 'element-plus';
import { api } from '@/api';
import { useAuth } from '@/store/auth';
const auth = useAuth(), hours = ref<number>(), ready = ref(false), loading = ref(false), saving = ref(false), error = ref('');
async function load() {
  if (!auth.can('settings.read')) return;
  loading.value = true; error.value = '';
  try { hours.value = (await api<{session_hours:number}>('/settings/session')).session_hours; ready.value = true; }
  catch (e) { error.value = e instanceof Error ? e.message : '登录设置读取失败'; }
  finally { loading.value = false; }
}
async function save() {
  if (saving.value) return;
  if (!Number.isInteger(hours.value) || hours.value! < 1 || hours.value! > 72) { error.value = '请输入 1–72 之间的整数小时'; return; }
  saving.value = true; error.value = '';
  try { await api('/settings/session', {method:'PUT',body:{session_hours:hours.value}}); ElMessage.success('登录有效期已保存，后续新登录生效'); }
  catch (e) { error.value = e instanceof Error ? e.message : '登录设置保存失败'; }
  finally { saving.value = false; }
}
onMounted(load);
</script>
<style scoped>
.session-settings{margin-top:24px}.session-settings h2{font-size:16px;margin:0 0 12px}.session-settings .el-form{margin-top:24px;max-width:700px}.session-settings .form-hint{max-width:620px;line-height:1.8;margin-top:8px}
</style>
