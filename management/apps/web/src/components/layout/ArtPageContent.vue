<template><div class="layout-content"><RouterView v-slot="{ Component }"><component :is="Component" :key="`${route.path}-${revision}`" /></RouterView><footer class="content-footer">{{ auth.settings.site_name }}<span>管理控制台</span></footer></div></template>
<script setup lang="ts">
import { onMounted, onUnmounted, ref } from 'vue';
import { useRoute } from 'vue-router';
import { useAuth } from '@/store/auth';
const auth = useAuth(); const route = useRoute(); const revision = ref(0);
const refresh = () => revision.value++;
onMounted(() => window.addEventListener('admin-page-refresh', refresh));
onUnmounted(() => window.removeEventListener('admin-page-refresh', refresh));
</script>
