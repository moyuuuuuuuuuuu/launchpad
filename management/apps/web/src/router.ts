import { createRouter, createWebHistory } from 'vue-router';
import { useAuth } from './store/auth';
import { pageRegistry } from './pages';
import { ApiError } from './api';

export const router = createRouter({ history: createWebHistory(), routes: [
  { path: '/login', name: 'Login', component: () => import('./views/Login.vue'), meta: { title: '登录' } },
  { path: '/', name: 'Layout', component: () => import('./views/index/index.vue'), children: [
    { path: '', name: 'Home', component: () => import('./views/Empty.vue') },
    ...Object.entries(pageRegistry).map(([key, page]) => ({ path: key, name: key, component: page.component, meta: { title: page.title, permission: page.permission } })),
    { path: 'profile', name: 'Profile', component: () => import('./views/Profile.vue'), meta: { title: '个人中心' } },
    { path: '403', name: 'Forbidden', component: () => import('./views/Empty.vue'), meta: { title: '无访问权限', forbidden: true } },
    { path: ':pathMatch(.*)*', name: 'NotFound', component: () => import('./views/Empty.vue'), meta: { title: '页面不存在' } },
  ] },
] });

const aliases = new Map<number, { path: string; component: string; remove: () => void }>();
function syncAliases() {
  const auth = useAuth();
  for (const [id, old] of aliases) {
    const current = auth.menus.find(m => m.id === id);
    if (!current || current.path !== old.path || current.component !== old.component) { old.remove(); aliases.delete(id); }
  }
  for (const menu of auth.menus) {
    const page = pageRegistry[menu.component];
    if (menu.kind !== 'page' || !page || menu.path === `/${menu.component}` || aliases.has(menu.id)) continue;
    aliases.set(menu.id, { path: menu.path, component: menu.component, remove: router.addRoute('Layout', { path: menu.path, name: `menu-${menu.id}`, component: page.component, meta: { title: menu.title, permission: page.permission } }) });
  }
}
router.beforeEach(async to => {
  const auth = useAuth();
  try { await auth.refresh(); }
  catch (error) {
    if (!(error instanceof ApiError) || error.status !== 401) {
      // 网络或服务错误也回到可重试的登录页，不把缓存身份当成有效授权。
      auth.clear(); syncAliases();
      return to.name === 'Login' ? true : { name: 'Login' };
    }
    auth.clear(); syncAliases();
    return to.name === 'Login' ? true : { name: 'Login', query: { redirect: to.fullPath } };
  }
  syncAliases();
  if (to.name === 'Login' || to.name === 'Home') return auth.home;
  if (to.name === 'NotFound' && router.resolve(to.fullPath).name !== 'NotFound') return to.fullPath;
  if (typeof to.meta.permission === 'string' && !auth.can(to.meta.permission)) return { name: 'Forbidden' };
  return true;
});
router.afterEach(to => {
  const auth = useAuth();
  const title = auth.menus.find(m => m.path === to.path)?.title ?? String(to.meta.title ?? '管理后台');
  document.title = `${title} · ${auth.settings.admin_title}`;
  auth.mobileOpen = false;
  if (auth.user && !['Login', 'Home', 'Forbidden', 'NotFound'].includes(String(to.name)) && !auth.tabs.some(t => t.path === to.path)) auth.tabs.push({ path: to.path, title });
  if (auth.tabs.length > 12) auth.tabs.shift();
});
