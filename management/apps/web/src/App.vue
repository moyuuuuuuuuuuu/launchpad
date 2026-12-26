<template><ElConfigProvider :locale="zhCn" :z-index="3000"><RouterView /></ElConfigProvider></template>
<script setup lang="ts">
import { onMounted, onUnmounted, watch } from 'vue';
import { useRoute } from 'vue-router';
import zhCn from 'element-plus/es/locale/lang/zh-cn';
import { useAuth } from './store/auth';
import { router } from './router';
const auth = useAuth();
const route = useRoute();
const expire = () => { auth.clear(); void router.replace('/login'); };
let timer: ReturnType<typeof setInterval>;
onMounted(() => {
  void auth.branding().catch(() => {});
  window.addEventListener('admin-session-expired', expire);
  timer = setInterval(() => { if (auth.user && !document.hidden) void auth.refresh(true).catch(expire); }, 60000);
});
onUnmounted(() => { clearInterval(timer); window.removeEventListener('admin-session-expired', expire); });
watch(() => auth.settings.admin_title, title => { document.title = `${String(route.meta.title ?? '管理后台')} · ${title}`; });
</script>
