<template>
  <div class="layout-sidebar" :class="{ collapsed: auth.collapsed, 'mobile-open': auth.mobileOpen }">
    <RouterLink :to="auth.home" class="brand" aria-label="返回首页">
      <img v-if="auth.settings.logo_data" :src="auth.settings.logo_data" alt="网站Logo" class="brand-mark" />
      <span v-else class="brand-mark"><ElIcon><Grid /></ElIcon></span>
      <div v-if="!auth.collapsed" class="brand-copy"><strong>{{ auth.settings.site_name }}</strong><span>{{ auth.settings.admin_title }}</span></div>
    </RouterLink>
    <div v-if="!auth.collapsed" class="nav-caption">管理控制台</div>
    <ElMenu router :default-active="route.path" :default-openeds="auth.tree.map(m => `directory-${m.id}`)" :collapse="auth.collapsed" :collapse-transition="false" class="sidebar-menu">
      <SidebarItem v-for="item in auth.tree" :key="item.id" :item="item" />
    </ElMenu>
    <div class="sidebar-footer"><span class="status-dot" /><span v-if="!auth.collapsed">启动台管理后台</span><span v-if="!auth.collapsed" class="version">v0.1</span></div>
  </div>
</template>
<script setup lang="ts">
import { Grid } from '@element-plus/icons-vue';
import { useRoute } from 'vue-router';
import { useAuth } from '@/store/auth';
import SidebarItem from './SidebarItem.vue';
const auth = useAuth(); const route = useRoute();
</script>
