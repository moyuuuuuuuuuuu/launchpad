<template>
  <PageHeading title="角色管理" description="按职责组合权限，再将角色分配给管理员。"><ElButton v-if="auth.can('roles.write')" type="primary" :icon="Plus" @click="edit()">新增角色</ElButton></PageHeading>
  <section class="page-panel"><ListFilters v-model:q="query.q" v-model:status="query.status" :loading="loading" placeholder="搜索角色名称" @search="load(true)" @reset="reset" />
    <div class="table-toolbar"><h2>角色列表 <span class="count-pill">{{ total }}</span></h2><ElButton text :icon="Refresh" aria-label="刷新列表" @click="load()" /></div>
    <PageTable :data="items" :loading="loading" :page="query.page" :page-size="query.pageSize" :total="total" @page="query.page = $event; load()" @size="query.pageSize = $event; load(true)">
      <ElTableColumn prop="name" label="角色名称" min-width="170" /><ElTableColumn prop="description" label="职责说明" min-width="220" show-overflow-tooltip />
      <ElTableColumn label="权限数量" width="100"><template #default="{ row }">{{ row.permission_codes.length }}</template></ElTableColumn><ElTableColumn prop="member_count" label="管理员数" width="105" />
      <ElTableColumn label="状态" width="110"><template #default="{ row }"><StatusDot :positive="row.enabled" /></template></ElTableColumn>
      <ElTableColumn v-if="auth.can('roles.write')" label="操作" width="150" fixed="right"><template #default="{ row }"><ElButton link type="primary" @click="edit(row as Role)">编辑授权</ElButton><ElButton link type="danger" @click="remove(row as Role)">删除</ElButton></template></ElTableColumn>
    </PageTable>
  </section>
  <ElDialog v-model="dialog" :title="editing ? '编辑角色与授权' : '新增角色'" width="680px" :close-on-click-modal="false" destroy-on-close>
    <ElForm ref="formRef" :model="form" label-position="top" @submit.prevent="save"><ElFormItem label="角色名称" prop="name" :rules="[{ required: true, message: '请输入角色名称' }]"><ElInput v-model="form.name" maxlength="50" /></ElFormItem><ElFormItem label="职责说明"><ElInput v-model="form.description" maxlength="200" /></ElFormItem><ElFormItem label="角色状态"><ElSwitch v-model="form.enabled" active-text="启用" inactive-text="停用" /></ElFormItem></ElForm>
    <div class="grant-heading"><strong>权限分配</strong><ElButton link type="primary" @click="selectAll">选择可分配权限</ElButton><ElButton link @click="form.permission_codes = []">清空</ElButton></div>
    <ElScrollbar max-height="320px"><div v-for="group in groups" :key="group.name" class="permission-group"><strong>{{ group.name }}</strong><ElCheckboxGroup v-model="form.permission_codes"><ElCheckbox v-for="permission in group.items" :key="permission.code" :value="permission.code" :disabled="!auth.can(permission.code)">{{ permission.name }}<span v-if="!permission.enabled" class="muted">（已停用）</span></ElCheckbox></ElCheckboxGroup></div></ElScrollbar>
    <template #footer><div class="dialog-footer"><ElButton @click="dialog = false">取消</ElButton><ElButton type="primary" :loading="saving" @click="save">保存</ElButton></div></template>
  </ElDialog>
</template>
<script setup lang="ts">
import { computed, nextTick, reactive, ref } from 'vue'; import { ElMessage, type FormInstance } from 'element-plus'; import { Plus, Refresh } from '@element-plus/icons-vue';
import PageHeading from '@/components/PageHeading.vue'; import PageTable from '@/components/PageTable.vue'; import ListFilters from '@/components/ListFilters.vue'; import StatusDot from '@/components/StatusDot.vue';
import { useList, confirmDelete } from '@/composables'; import { api } from '@/api'; import { useAuth } from '@/store/auth'; import type { Role, Permission } from '@/types';
const auth = useAuth(); const { items, total, loading, query, load, reset } = useList<Role>('/roles');
const dialog = ref(false); const editing = ref<number | null>(null); const saving = ref(false); const formRef = ref<FormInstance>(); const permissions = ref<Permission[]>([]);
const form = reactive({ name: '', description: '', enabled: true, permission_codes: [] as string[] });
const groups = computed(() => [...new Set(permissions.value.map(p => p.module))].map(name => ({ name, items: permissions.value.filter(p => p.module === name) })));
async function edit(row?: Role) { try { permissions.value = await api('/permissions/options'); } catch { return; } editing.value = row?.id ?? null; Object.assign(form, { name: row?.name ?? '', description: row?.description ?? '', enabled: row?.enabled ?? true, permission_codes: [...(row?.permission_codes ?? [])] }); dialog.value = true; await nextTick(); formRef.value?.clearValidate(); }
function selectAll() { form.permission_codes = [...new Set([...form.permission_codes, ...permissions.value.filter(p => auth.can(p.code)).map(p => p.code)])]; }
async function save() { if (saving.value) return; try { await formRef.value?.validate(); } catch { return; } saving.value = true; try { await api(editing.value ? `/roles/${editing.value}` : '/roles', { method: editing.value ? 'PUT' : 'POST', body: form }); dialog.value = false; ElMessage.success('角色已保存，授权立即生效'); await auth.refresh(true); await load(); } catch { /* 请求层已提示 */ } finally { saving.value = false; } }
function remove(row: Role) { return confirmDelete(`确定删除角色「${row.name}」？已分配给管理员的角色需先解除关联。`, () => api(`/roles/${row.id}`, { method: 'DELETE' }), load); }
</script>
