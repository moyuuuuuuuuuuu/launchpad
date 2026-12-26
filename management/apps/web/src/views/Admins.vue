<template>
  <PageHeading title="管理员管理" description="维护后台账号，为每位管理员分配合适的角色。"><ElButton v-if="auth.can('admins.write')" type="primary" :icon="Plus" @click="edit()">新增管理员</ElButton></PageHeading>
  <section class="page-panel">
    <ListFilters v-model:q="query.q" v-model:status="query.status" :loading="loading" placeholder="搜索账号或姓名" @search="load(true)" @reset="reset" />
    <div class="table-toolbar"><h2>管理员列表 <span class="count-pill">{{ total }}</span></h2><ElButton text :icon="Refresh" aria-label="刷新列表" @click="load()" /></div>
    <PageTable :data="items" :loading="loading" :page="query.page" :page-size="query.pageSize" :total="total" @page="query.page = $event; load()" @size="query.pageSize = $event; load(true)">
      <ElTableColumn label="管理员" min-width="220"><template #default="{ row }"><div class="row-identity"><span class="avatar">{{ row.display_name.slice(0, 1) }}</span><div><strong>{{ row.display_name }} <ElTag v-if="row.is_super_admin" type="info" size="small">超级管理员</ElTag></strong><small>{{ row.username }}</small></div></div></template></ElTableColumn>
      <ElTableColumn label="所属角色" min-width="180"><template #default="{ row }"><span v-if="row.is_super_admin" class="muted">全部权限</span><div v-else-if="row.roles.length" class="tags"><ElTag v-for="role in row.roles" :key="role" type="info" size="small">{{ role }}</ElTag></div><span v-else class="muted">未分配角色</span></template></ElTableColumn>
      <ElTableColumn label="状态" width="110"><template #default="{ row }"><StatusDot :positive="row.enabled" /></template></ElTableColumn>
      <ElTableColumn label="创建时间" min-width="175"><template #default="{ row }"><span class="muted">{{ formatTime(row.created_at) }}</span></template></ElTableColumn>
      <ElTableColumn v-if="auth.can('admins.write')" label="操作" width="150" fixed="right"><template #default="{ row }"><template v-if="!row.is_super_admin"><ElButton link type="primary" @click="edit(row as Admin)">编辑</ElButton><ElButton link type="danger" :disabled="row.id === auth.user?.id" @click="remove(row as Admin)">删除</ElButton></template><RouterLink v-else to="/profile" class="muted">个人中心维护</RouterLink></template></ElTableColumn>
    </PageTable>
  </section>
  <ElDialog v-model="dialog" :title="editing ? '编辑管理员' : '新增管理员'" width="530px" :close-on-click-modal="false" destroy-on-close>
    <ElForm ref="formRef" :model="form" :rules="rules" label-position="top" @submit.prevent="save">
      <ElFormItem label="登录账号" prop="username"><ElInput v-model="form.username" maxlength="32" autocomplete="off" placeholder="3～32位字母、数字或下划线" /></ElFormItem>
      <ElFormItem label="显示名称" prop="display_name"><ElInput v-model="form.display_name" maxlength="50" /></ElFormItem>
      <ElFormItem :label="editing ? '重置密码' : '初始密码'" prop="password"><ElInput v-model="form.password" type="password" show-password maxlength="128" autocomplete="new-password" :placeholder="editing ? '留空保留当前密码' : '至少12位'" /><div v-if="editing" class="form-hint">重置密码后，该账号的所有登录会话将失效。</div></ElFormItem>
      <ElFormItem label="角色"><ElSelect v-model="form.role_ids" multiple placeholder="选择角色" style="width:100%"><ElOption v-for="role in roleOptions" :key="role.id" :label="role.name + (role.enabled ? '' : '（已停用）')" :value="role.id" /></ElSelect><div class="form-hint">未分配角色的账号只能访问个人中心。</div></ElFormItem>
      <ElFormItem label="账号状态"><ElSwitch v-model="form.enabled" active-text="启用" inactive-text="停用" /></ElFormItem>
    </ElForm>
    <template #footer><div class="dialog-footer"><ElButton @click="dialog = false">取消</ElButton><ElButton type="primary" :loading="saving" @click="save">保存</ElButton></div></template>
  </ElDialog>
</template>
<script setup lang="ts">
import { nextTick, reactive, ref } from 'vue';
import { ElMessage, type FormInstance, type FormRules } from 'element-plus';
import { Plus, Refresh } from '@element-plus/icons-vue';
import PageHeading from '@/components/PageHeading.vue'; import PageTable from '@/components/PageTable.vue'; import ListFilters from '@/components/ListFilters.vue'; import StatusDot from '@/components/StatusDot.vue';
import { useList, confirmDelete, formatTime } from '@/composables'; import { api } from '@/api'; import { useAuth } from '@/store/auth'; import type { Admin } from '@/types';
const auth = useAuth(); const { items, total, loading, query, load, reset } = useList<Admin>('/admins');
const dialog = ref(false); const editing = ref<number | null>(null); const saving = ref(false); const formRef = ref<FormInstance>();
const roleOptions = ref<{ id: number; name: string; enabled: boolean }[]>([]);
const form = reactive({ username: '', display_name: '', password: '', enabled: true, role_ids: [] as number[] });
const rules: FormRules = { username: [{ required: true, message: '请输入账号', trigger: 'blur' }, { pattern: /^[a-zA-Z0-9_.-]{3,32}$/, message: '账号格式不正确', trigger: 'blur' }], display_name: [{ required: true, message: '请输入显示名称', trigger: 'blur' }], password: [{ validator: (_r, value: string, callback) => (!editing.value || value) && value.length < 12 ? callback(new Error('密码至少12位')) : callback(), trigger: 'blur' }] };
async function edit(row?: Admin) {
  try { roleOptions.value = await api('/roles/options'); } catch { return; }
  editing.value = row?.id ?? null; Object.assign(form, { username: row?.username ?? '', display_name: row?.display_name ?? '', password: '', enabled: row?.enabled ?? true, role_ids: [...(row?.role_ids ?? [])] });
  dialog.value = true; await nextTick(); formRef.value?.clearValidate();
}
async function save() {
  if (saving.value) return;
  try { await formRef.value?.validate(); } catch { return; }
  saving.value = true;
  try { await api(editing.value ? `/admins/${editing.value}` : '/admins', { method: editing.value ? 'PUT' : 'POST', body: { ...form, password: form.password || undefined } }); dialog.value = false; ElMessage.success('管理员已保存'); await auth.refresh(true); await load(); }
  catch { /* 请求层已提示 */ } finally { saving.value = false; }
}
function remove(row: Admin) { return confirmDelete(`确定删除管理员「${row.display_name}」？该账号的登录会话将同时失效。`, () => api(`/admins/${row.id}`, { method: 'DELETE' }), load); }
</script>
