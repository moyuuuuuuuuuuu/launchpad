<!-- 布局容器 -->
<template>
  <div class="app-layout">
    <aside id="app-sidebar">
      <ArtSidebarMenu />
    </aside>

    <main id="app-main">
      <div id="app-header">
        <ArtHeaderBar />
      </div>
      <div id="app-content">
        <ArtPageContent />
      </div>
    </main>

    <button v-if="auth.mobileOpen" class="sidebar-backdrop" aria-label="关闭导航" @click="auth.mobileOpen = false" />
  </div>
</template>

<script setup lang="ts">
  import ArtSidebarMenu from '@/components/layout/ArtSidebarMenu.vue';
  import ArtHeaderBar from '@/components/layout/ArtHeaderBar.vue';
  import ArtPageContent from '@/components/layout/ArtPageContent.vue';
  import { useAuth } from '@/store/auth';
  const auth = useAuth();
  defineOptions({ name: 'AppLayout' })
</script>

<style lang="scss" scoped>
  @use './style';
</style>
