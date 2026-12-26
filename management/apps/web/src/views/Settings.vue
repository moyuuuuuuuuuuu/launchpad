<template>
  <PageHeading title="基础设置" description="管理网站信息、登录有效期和订阅价格。" />
  <section class="page-panel settings-panel" v-loading="loading"><div class="settings-heading"><h2>网站信息</h2><p>这些信息会显示在登录页、导航栏和浏览器标签页。</p></div>
    <ElForm ref="formRef" :model="form" label-position="top" class="settings-form" :disabled="!auth.can('settings.write')" @submit.prevent="save">
      <ElFormItem label="网站名称" prop="site_name" :rules="[{ required: true, message: '请输入网站名称' }]"><ElInput v-model="form.site_name" maxlength="50" placeholder="例如 My Project" /><div class="form-hint">用于导航栏和登录页的品牌名称。</div></ElFormItem>
      <ElFormItem label="后台标题" prop="admin_title" :rules="[{ required: true, message: '请输入后台标题' }]"><ElInput v-model="form.admin_title" maxlength="60" placeholder="例如 项目管理后台" /></ElFormItem>
      <ElFormItem label="网站 Logo"><div class="logo-control"><div class="logo-preview"><img v-if="form.logo_data" :src="form.logo_data" alt="Logo预览" /><ElIcon v-else :size="28"><Grid /></ElIcon></div><div><ElButton :icon="Upload" @click="fileRef?.click()">选择图片</ElButton><ElButton v-if="form.logo_data" text @click="form.logo_data = ''">移除</ElButton><p class="form-hint">支持 PNG、JPEG、WebP，最大 256KB。建议使用正方形图片。</p></div></div><input ref="fileRef" type="file" hidden accept="image/png,image/jpeg,image/webp" aria-label="上传网站Logo" @change="chooseLogo" /></ElFormItem>
      <div class="settings-save"><ElButton v-if="auth.can('settings.write')" type="primary" :loading="saving" native-type="submit">保存设置</ElButton></div>
    </ElForm>
  </section>
  <SessionSettings />
  <BusinessSettings />
</template>
<script setup lang="ts">
import { onMounted, reactive, ref } from 'vue'; import { ElMessage, type FormInstance } from 'element-plus'; import { Grid, Upload } from '@element-plus/icons-vue'; import PageHeading from '@/components/PageHeading.vue'; import { useAuth } from '@/store/auth'; import { api } from '@/api'; import type { Settings } from '@/types';
import BusinessSettings from '@/components/BusinessSettings.vue';
import SessionSettings from '@/components/SessionSettings.vue';
const auth = useAuth(); const loading = ref(true); const saving = ref(false); const formRef = ref<FormInstance>(); const fileRef = ref<HTMLInputElement>(); const form = reactive<Settings>({ site_name: '', admin_title: '', logo_data: '' });
onMounted(async () => { try { Object.assign(form, await api<Settings>('/settings')); } catch { /* 请求层已提示 */ } finally { loading.value = false; } });
function chooseLogo(event: Event) { const input = event.target as HTMLInputElement; const file = input.files?.[0]; input.value = ''; if (!file) return; if (!['image/png', 'image/jpeg', 'image/webp'].includes(file.type) || file.size > 256 * 1024) { ElMessage.error('请选择256KB以内的PNG、JPEG或WebP图片'); return; } const reader = new FileReader(); reader.onload = () => { form.logo_data = String(reader.result); }; reader.onerror = () => ElMessage.error('图片读取失败'); reader.readAsDataURL(file); }
async function save() { if (saving.value) return; try { await formRef.value?.validate(); } catch { return; } saving.value = true; try { await api('/settings', { method: 'PUT', body: form }); await auth.branding(); ElMessage.success('基础设置已保存'); } catch { /* 请求层已提示 */ } finally { saving.value = false; } }
</script>
<style scoped>.settings-panel{max-width:100%}.settings-heading{padding:4px 0 24px;border-bottom:1px solid #edf0f4}.settings-heading h2{font-size:15px;margin:0 0 9px;font-weight:600}.settings-heading p{font-size:12px;color:#8794a5;margin:0}.settings-form{max-width:620px;padding-top:25px}.settings-form .el-form-item{margin-bottom:24px}.logo-control{display:flex;align-items:center;gap:20px}.logo-preview{width:80px;height:80px;border:1px dashed #d5deec;border-radius:6px;background:#f8faff;display:flex;align-items:center;justify-content:center;color:#8aa3e8;flex-shrink:0}.logo-preview img{width:60px;height:60px;object-fit:contain}.settings-save{padding-top:20px;border-top:1px solid #edf0f4;margin-top:34px}@media(max-width:600px){.logo-control{align-items:flex-start;gap:12px}}</style>
