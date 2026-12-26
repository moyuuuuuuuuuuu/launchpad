import { defineStore } from 'pinia';
import { computed, ref } from 'vue';
import { api } from '../api';
import type { Menu, User, Settings } from '../types';
export const useAuth = defineStore('auth', () => {
  const user = ref<User | null>(null);
  const menus = ref<Menu[]>([]);
  const settings = ref<Settings>({ site_name: '启动台', admin_title: '启动台管理后台', logo_data: '' });
  const tabs = ref<{ path: string; title: string }[]>([]);
  const collapsed = ref(false);
  const mobileOpen = ref(false);
  let loadedAt = 0;
  const can = (code: string) => Boolean(user.value?.permissions.includes('*') || user.value?.permissions.includes(code));
  const tree = computed(() => {
    const nest = (parent: number | null): Menu[] => menus.value.filter(m => m.parent_id === parent).map(m => ({ ...m, children: nest(m.id) }));
    return nest(null);
  });
  const home = computed(() => menus.value.find(m => m.kind === 'page')?.path ?? '/profile');
  async function refresh(force = false) {
    if (!force && user.value && Date.now() - loadedAt < 15000) return;
    const [profile, navigation] = await Promise.all([api<User>('/auth/me', { silent: true }), api<Menu[]>('/navigation', { silent: true })]);
    if (user.value?.id !== profile.id) tabs.value = [];
    user.value = profile; menus.value = navigation; loadedAt = Date.now();
    tabs.value = tabs.value.filter(t => t.path === '/profile' || navigation.some(m => m.kind === 'page' && m.path === t.path));
  }
  async function branding() { settings.value = await api<Settings>('/public/settings', { silent: true }); }
  function clear() { user.value = null; menus.value = []; tabs.value = []; loadedAt = 0; }
  return { user, menus, tree, home, settings, tabs, collapsed, mobileOpen, can, refresh, branding, clear };
});
