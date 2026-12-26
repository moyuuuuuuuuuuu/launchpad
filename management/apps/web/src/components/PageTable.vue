<template><div class="table-frame"><ArtTable :data="data" :loading="loading" :pagination="{ current: page, size: pageSize, total }" :pagination-options="{ align: 'right' }" :show-table-header="false" empty-height="280px" @pagination:current-change="$emit('page', $event)" @pagination:size-change="$emit('size', $event)"><slot /></ArtTable></div></template>
<script setup lang="ts">
import ArtTable from './core/tables/art-table/index.vue';
defineProps<{ data: Record<string, any>[]; loading: boolean; page: number; pageSize: number; total: number }>();
defineEmits<{ page: [value: number]; size: [value: number] }>();
</script>
