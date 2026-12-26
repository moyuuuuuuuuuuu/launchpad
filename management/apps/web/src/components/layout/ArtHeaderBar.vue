<template>
  <header class="header-bar">
    <div class="header-left">
      <ElButton text circle :aria-label="auth.collapsed ? '展开导航' : '折叠导航'" @click="toggle"><ElIcon><Expand v-if="auth.collapsed" /><Fold v-else /></ElIcon></ElButton>
      <ElBreadcrumb separator="/"><ElBreadcrumbItem :to="auth.home">控制台</ElBreadcrumbItem><ElBreadcrumbItem>{{ title }}</ElBreadcrumbItem></ElBreadcrumb>
    </div>
    <div class="header-right">
      <ElButton text circle aria-label="刷新当前页面" @click="reload"><ElIcon><Refresh /></ElIcon></ElButton>
      <span class="header-divider" />
      <ElDropdown trigger="click" @command="command">
        <button class="user-menu"><span class="avatar">{{ (auth.user?.display_name || '管').slice(0, 1) }}</span><span class="user-name">{{ auth.user?.display_name }}</span><ElIcon><ArrowDown /></ElIcon></button>
        <template #dropdown><ElDropdownMenu><ElDropdownItem command="profile">个人中心</ElDropdownItem><ElDropdownItem command="logout" divided>退出登录</ElDropdownItem></ElDropdownMenu></template>
      </ElDropdown>
    </div>
  </header>
  <ArtWorkTab />
</template>
<script setup lang="ts">
import { computed } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { ArrowDown, Fold, Expand, Refresh } from '@element-plus/icons-vue';
import { useAuth } from '@/store/auth';
import { api } from '@/api';
import ArtWorkTab from './ArtWorkTab.vue';
const auth = useAuth(); const route = useRoute(); const router = useRouter();
const title = computed(() => auth.menus.find(m => m.path === route.path)?.title ?? String(route.meta.title));
function toggle() { if (window.innerWidth <= 800) auth.mobileOpen = !auth.mobileOpen; else auth.collapsed = !auth.collapsed; }
function reload() { window.dispatchEvent(new Event('admin-page-refresh')); }
async function command(value: string) {
  if (value === 'profile') { await router.push('/profile'); return; }
  try { await api('/auth/logout', { method: 'POST' }); auth.clear(); await router.replace('/login'); } catch { /* 请求层已提示 */ }
}
</script>
