<template>
  <nav class="work-tabs" aria-label="已打开的页面">
    <div v-for="tab in auth.tabs" :key="tab.path" class="work-tab" :class="{ active: route.path === tab.path }">
      <RouterLink :to="tab.path"><span v-if="route.path === tab.path" class="tab-dot" />{{ tab.title }}</RouterLink>
      <button v-if="auth.tabs.length > 1" :aria-label="`关闭${tab.title}`" @click="close(tab.path)"><ElIcon><Close /></ElIcon></button>
    </div>
  </nav>
</template>
<script setup lang="ts">
import { Close } from '@element-plus/icons-vue';
import { useRoute, useRouter } from 'vue-router';
import { useAuth } from '@/store/auth';
const auth = useAuth(); const route = useRoute(); const router = useRouter();
function close(path: string) {
  const index = auth.tabs.findIndex(t => t.path === path);
  auth.tabs = auth.tabs.filter(t => t.path !== path);
  if (route.path === path) void router.push(auth.tabs[Math.max(0, index - 1)]?.path ?? auth.home);
}
</script>
