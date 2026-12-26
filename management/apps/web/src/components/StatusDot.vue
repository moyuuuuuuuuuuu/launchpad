<template><span class="status-label"><span class="status-dot" :class="positive ? 'positive' : 'muted'" />{{ label ?? (positive ? '已启用' : '已停用') }}</span></template>
<script setup lang="ts">defineProps<{ positive: boolean; label?: string }>();</script>
