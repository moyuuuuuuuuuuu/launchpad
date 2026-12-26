<template>
  <PageHeading title="菜单管理" description="整理导航结构，设置菜单名称、页面入口与显示顺序。"><ElButton v-if="auth.can('menus.write')" type="primary" :icon="Plus" @click="edit()">新增菜单</ElButton></PageHeading>
  <section class="page-panel">
    <div class="table-toolbar" style="border:0;padding-top:0;margin:0"><h2>导航结构 <span class="count-pill">{{ items.length }}</span></h2><ElButton text :icon="Refresh" aria-label="刷新菜单" @click="load" /></div>
    <ElTable v-loading="loading" :data="tree" row-key="id" default-expand-all :tree-props="{ children: 'children' }">
      <ElTableColumn prop="title" label="菜单名称" min-width="200" /><ElTableColumn label="类型" width="100"><template #default="{ row }"><ElTag size="small" type="info">{{ row.kind === 'directory' ? '目录' : '页面' }}</ElTag></template></ElTableColumn><ElTableColumn prop="path" label="访问路径" min-width="175" /><ElTableColumn prop="permission_code" label="访问权限" min-width="180" /><ElTableColumn prop="sort_order" label="排序" width="80" />
      <ElTableColumn label="显示" width="100"><template #default="{ row }"><StatusDot :positive="row.enabled" :label="row.enabled ? '显示' : '隐藏'" /></template></ElTableColumn>
      <ElTableColumn v-if="auth.can('menus.write')" label="操作" width="140" fixed="right"><template #default="{ row }"><ElButton link type="primary" @click="edit(row as Menu)">编辑</ElButton><ElButton link type="danger" @click="remove(row as Menu)">删除</ElButton></template></ElTableColumn>
      <template #empty><ElEmpty description="暂无菜单" :image-size="90" /></template>
    </ElTable>
  </section>
  <ElDialog v-model="dialog" :title="editing ? '编辑菜单' : '新增菜单'" width="560px" :close-on-click-modal="false" destroy-on-close>
    <ElForm ref="formRef" :model="form" label-position="top" @submit.prevent="save">
      <ElFormItem label="菜单类型"><ElRadioGroup v-model="form.kind" @change="changeKind"><ElRadioButton value="directory">目录</ElRadioButton><ElRadioButton value="page">页面</ElRadioButton></ElRadioGroup></ElFormItem>
      <ElFormItem label="上级目录"><ElSelect v-model="form.parent_id" clearable placeholder="根级菜单" style="width:100%" @clear="form.parent_id = null"><ElOption v-for="parent in parents" :key="parent.id" :label="parent.title" :value="parent.id" /></ElSelect></ElFormItem>
      <ElFormItem label="菜单名称" prop="title" :rules="[{ required: true, message: '请输入菜单名称' }]"><ElInput v-model="form.title" maxlength="50" /></ElFormItem>
      <ElFormItem label="访问路径" prop="path" :rules="[{ required: true, pattern: /^\/[a-z][a-z0-9/-]*$/, message: '请输入以 / 开头的英文路径' }]"><ElInput v-model="form.path" placeholder="例如 /content" maxlength="120" /></ElFormItem>
      <template v-if="form.kind === 'page'"><ElFormItem label="关联页面" prop="component" :rules="[{ required: true, message: '请选择关联页面' }]"><ElSelect v-model="form.component" style="width:100%" @change="selectComponent"><ElOption v-for="(page, key) in components" :key="key" :label="page.title" :value="String(key)" /></ElSelect></ElFormItem><ElFormItem label="访问权限"><ElInput :model-value="form.permission_code ?? ''" readonly /></ElFormItem></template>
      <div class="form-grid"><ElFormItem label="图标"><ElSelect v-model="form.icon"><ElOption v-for="icon in icons" :key="icon" :label="icon" :value="icon" /></ElSelect></ElFormItem><ElFormItem label="排序"><ElInputNumber v-model="form.sort_order" :min="0" :max="99999" /></ElFormItem></div>
      <ElFormItem label="导航显示"><ElSwitch v-model="form.enabled" active-text="显示" inactive-text="隐藏" /><div class="form-hint">隐藏仅影响导航展示，功能访问仍由角色权限控制。</div></ElFormItem>
    </ElForm><template #footer><div class="dialog-footer"><ElButton @click="dialog = false">取消</ElButton><ElButton type="primary" :loading="saving" @click="save">保存</ElButton></div></template>
  </ElDialog>
</template>
<script setup lang="ts">
import { computed, nextTick, onMounted, reactive, ref } from 'vue'; import { ElMessage, type FormInstance } from 'element-plus'; import { Plus, Refresh } from '@element-plus/icons-vue';
import PageHeading from '@/components/PageHeading.vue'; import StatusDot from '@/components/StatusDot.vue'; import { api } from '@/api'; import { useAuth } from '@/store/auth'; import { confirmDelete } from '@/composables'; import type { Menu } from '@/types';
const auth = useAuth(); const items = ref<Menu[]>([]); const components = ref<Record<string, { title: string; permission: string }>>({}); const icons = ref<string[]>([]); const loading = ref(false); const dialog = ref(false); const editing = ref<number | null>(null); const saving = ref(false); const formRef = ref<FormInstance>();
const form = reactive({ parent_id: null as number | null, title: '', kind: 'directory' as 'directory' | 'page', path: '', component: '', icon: 'FolderOpened', permission_code: null as string | null, sort_order: 10, enabled: true });
const tree = computed(() => { const nest = (parent: number | null): Menu[] => items.value.filter(m => m.parent_id === parent).map(m => ({ ...m, children: nest(m.id) })); return nest(null); });
const parents = computed(() => items.value.filter(m => m.kind === 'directory' && m.id !== editing.value));
async function load() { loading.value = true; try { const data = await api<{ items: Menu[]; components: typeof components.value; icons: string[] }>('/menus'); items.value = data.items; components.value = data.components; icons.value = data.icons; } catch { /* 请求层已提示 */ } finally { loading.value = false; } }
onMounted(load);
async function edit(row?: Menu) { editing.value = row?.id ?? null; Object.assign(form, { parent_id: row?.parent_id ?? null, title: row?.title ?? '', kind: row?.kind ?? 'directory', path: row?.path ?? '', component: row?.component ?? '', icon: row?.icon ?? 'FolderOpened', permission_code: row?.permission_code ?? null, sort_order: row?.sort_order ?? 10, enabled: row?.enabled ?? true }); dialog.value = true; await nextTick(); formRef.value?.clearValidate(); }
function selectComponent() { form.permission_code = components.value[form.component]?.permission ?? null; }
function changeKind() { form.component = ''; form.permission_code = null; }
async function save() { if (saving.value) return; try { await formRef.value?.validate(); } catch { return; } saving.value = true; try { await api(editing.value ? `/menus/${editing.value}` : '/menus', { method: editing.value ? 'PUT' : 'POST', body: { ...form, parent_id: form.parent_id || null } }); dialog.value = false; ElMessage.success('菜单已保存'); await auth.refresh(true); await load(); } catch { /* 请求层已提示 */ } finally { saving.value = false; } }
function remove(row: Menu) { return confirmDelete(`确定删除菜单「${row.title}」？目录需先清空子菜单。`, () => api(`/menus/${row.id}`, { method: 'DELETE' }), async () => { await auth.refresh(true); await load(); }); }
</script>
