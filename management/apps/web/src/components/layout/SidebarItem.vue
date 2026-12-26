<template>
  <ElSubMenu v-if="item.kind === 'directory'" :index="`directory-${item.id}`">
    <template #title><ElIcon><component :is="icon" /></ElIcon><span>{{ item.title }}</span></template>
    <SidebarItem v-for="child in item.children" :key="child.id" :item="child" />
  </ElSubMenu>
  <ElMenuItem v-else :index="item.path"><ElIcon><component :is="icon" /></ElIcon><template #title>{{ item.title }}</template></ElMenuItem>
</template>
<script setup lang="ts">
import { computed } from 'vue';
import { User, UserFilled, Menu as MenuIcon, Key, Document, Monitor, Setting, FolderOpened, Grid } from '@element-plus/icons-vue';
import type { Menu } from '@/types';
const props = defineProps<{ item: Menu }>();
const registry: Record<string, unknown> = { User, UserFilled, Menu: MenuIcon, Key, Document, Monitor, Setting, FolderOpened, Grid };
const icon = computed(() => registry[props.item.icon] ?? Grid);
</script>
