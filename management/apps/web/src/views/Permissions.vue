<template>
  <PageHeading title="权限管理" description="统一维护权限目录，供角色授权与项目功能使用。"><ElButton v-if="auth.can('permissions.write')" type="primary" :icon="Plus" @click="edit()">新增权限</ElButton></PageHeading>
  <section class="page-panel"><ListFilters v-model:q="query.q" v-model:status="query.status" :loading="loading" placeholder="搜索权限名称、权限码或模块" @search="load(true)" @reset="reset" />
    <div class="table-toolbar"><h2>权限目录 <span class="count-pill">{{ total }}</span></h2><ElButton text :icon="Refresh" aria-label="刷新列表" @click="load()" /></div>
    <PageTable :data="items" :loading="loading" :page="query.page" :page-size="query.pageSize" :total="total" @page="query.page = $event; load()" @size="query.pageSize = $event; load(true)">
      <ElTableColumn prop="name" label="权限名称" min-width="160" /><ElTableColumn label="权限码" min-width="200"><template #default="{ row }"><span class="mono">{{ row.code }}</span></template></ElTableColumn><ElTableColumn prop="module" label="所属模块" min-width="125" />
      <ElTableColumn label="来源" width="95"><template #default="{ row }"><ElTag size="small" type="info">{{ row.built_in ? '系统内置' : '项目扩展' }}</ElTag></template></ElTableColumn>
      <ElTableColumn label="状态" width="110"><template #default="{ row }"><StatusDot :positive="row.enabled" /></template></ElTableColumn>
      <ElTableColumn v-if="auth.can('permissions.write')" label="操作" width="140" fixed="right"><template #default="{ row }"><ElButton link type="primary" @click="edit(row as Permission)">编辑</ElButton><ElButton v-if="!row.built_in" link type="danger" @click="remove(row as Permission)">删除</ElButton></template></ElTableColumn>
    </PageTable>
  </section>
  <ElDialog v-model="dialog" :title="editing ? '编辑权限' : '新增权限'" width="530px" :close-on-click-modal="false" destroy-on-close>
    <ElForm ref="formRef" :model="form" label-position="top" @submit.prevent="save">
      <ElFormItem label="权限名称" prop="name" :rules="[{ required: true, message: '请输入权限名称' }]"><ElInput v-model="form.name" maxlength="60" /></ElFormItem>
      <ElFormItem label="权限码" prop="code" :rules="[{ required: true, pattern: /^[a-z][a-z0-9_-]*(?:\.[a-z][a-z0-9_-]*)+$/, message: '请输入类似 articles.read 的权限码' }]"><ElInput v-model="form.code" :disabled="Boolean(editing)" placeholder="例如 articles.read" maxlength="100" /><div class="form-hint">权限码创建后不能修改。新增权限需要对应功能接入后生效。</div></ElFormItem>
      <ElFormItem label="所属模块" prop="module" :rules="[{ required: true, message: '请输入所属模块' }]"><ElInput v-model="form.module" maxlength="40" /></ElFormItem><ElFormItem label="用途说明"><ElInput v-model="form.description" type="textarea" maxlength="200" :rows="2" /></ElFormItem><ElFormItem label="权限状态"><ElSwitch v-model="form.enabled" active-text="启用" inactive-text="停用" /></ElFormItem>
    </ElForm><template #footer><div class="dialog-footer"><ElButton @click="dialog = false">取消</ElButton><ElButton type="primary" :loading="saving" @click="save">保存</ElButton></div></template>
  </ElDialog>
</template>
<script setup lang="ts">
import { nextTick, reactive, ref } from 'vue'; import { ElMessage, type FormInstance } from 'element-plus'; import { Plus, Refresh } from '@element-plus/icons-vue';
import PageHeading from '@/components/PageHeading.vue'; import PageTable from '@/components/PageTable.vue'; import ListFilters from '@/components/ListFilters.vue'; import StatusDot from '@/components/StatusDot.vue';
import { useList, confirmDelete } from '@/composables'; import { api } from '@/api'; import { useAuth } from '@/store/auth'; import type { Permission } from '@/types';
const auth = useAuth(); const { items, total, loading, query, load, reset } = useList<Permission>('/permissions'); const dialog = ref(false); const editing = ref<string | null>(null); const saving = ref(false); const formRef = ref<FormInstance>();
const form = reactive({ code: '', name: '', module: '', description: '', enabled: true });
async function edit(row?: Permission) { editing.value = row?.code ?? null; Object.assign(form, { code: row?.code ?? '', name: row?.name ?? '', module: row?.module ?? '', description: row?.description ?? '', enabled: row?.enabled ?? true }); dialog.value = true; await nextTick(); formRef.value?.clearValidate(); }
async function save() { if (saving.value) return; try { await formRef.value?.validate(); } catch { return; } saving.value = true; try { const { code, ...rest } = form; await api(editing.value ? `/permissions/${editing.value}` : '/permissions', { method: editing.value ? 'PUT' : 'POST', body: editing.value ? rest : form }); dialog.value = false; ElMessage.success('权限已保存'); await auth.refresh(true); await load(); } catch { /* 请求层已提示 */ } finally { saving.value = false; } }
function remove(row: Permission) { return confirmDelete(`确定删除权限「${row.name}」？被角色或菜单引用的权限需先解除关联。`, () => api(`/permissions/${row.code}`, { method: 'DELETE' }), load); }
</script>
