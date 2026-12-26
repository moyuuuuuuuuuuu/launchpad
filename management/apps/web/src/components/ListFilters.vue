<template>
  <ElForm class="list-filters" :inline="true" @submit.prevent="$emit('search')">
    <ElFormItem><ElInput :model-value="q" @update:model-value="$emit('update:q', $event)" :placeholder="placeholder ?? '搜索关键词'" aria-label="搜索关键词" clearable :prefix-icon="Search" /></ElFormItem>
    <ElFormItem v-if="showStatus !== false"><ElSelect :model-value="status" @update:model-value="$emit('update:status', $event)" aria-label="筛选状态"><ElOption label="全部状态" value="all" /><ElOption v-for="item in options ?? defaultOptions" :key="item.value" :label="item.label" :value="item.value" /></ElSelect></ElFormItem>
    <slot />
    <ElFormItem><ElButton native-type="submit" :loading="loading">查询</ElButton><ElButton @click="$emit('reset')">重置</ElButton></ElFormItem>
  </ElForm>
</template>
<script setup lang="ts">
import { Search } from '@element-plus/icons-vue';
withDefaults(defineProps<{ q: string; status?: string; loading?: boolean; showStatus?: boolean; placeholder?: string; options?: { label: string; value: string }[] }>(), { showStatus: true });
defineEmits<{ 'update:q': [value: string]; 'update:status': [value: string]; search: []; reset: [] }>();
const defaultOptions = [{ label: '已启用', value: 'enabled' }, { label: '已停用', value: 'disabled' }];
</script>
