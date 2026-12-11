<script setup>
import { computed, onMounted, reactive, ref, watch } from 'vue';
import { ElMessage } from 'element-plus';
import { Grid, User, Monitor, Key, Document, Refresh, Search, ArrowRight, Plus, SwitchButton, CircleCheck } from '@element-plus/icons-vue';
import { api, onUnauthorized } from './api';

const sections = [
  { id: 'overview', name: '运行概览', icon: Grid, description: '账户、设备与订阅的当前状态。' },
  { id: 'accounts', name: '用户管理', icon: User, description: '查询已注册账户，查看权益与设备。' },
  { id: 'devices', name: '设备管理', icon: Monitor, description: '管理账户绑定的授权设备与席位。' },
  { id: 'grants', name: '授权管理', icon: Key, description: '授予与管理手动订阅，保留完整记录。' },
  { id: 'audit', name: '操作记录', icon: Document, description: '查看账户活动和管理操作记录。' },
];
const current = ref('overview'), section = computed(() => sections.find(item => item.id === current.value));
const initializing = ref(true), operator = ref(''), loginBusy = ref(false), loginError = ref('');
const login = reactive({ username: '', password: '' });
const overview = ref(null), overviewError = ref(''), overviewBusy = ref(false);
const rows = ref([]), total = ref(0), loading = ref(false), listError = ref('');
const query = ref(''), state = ref(''), page = ref(1), pageSize = ref(20);
const detail = ref(null), detailOpen = ref(false), detailBusy = ref(false), detailError = ref('');
const action = ref(null), reason = ref(''), saving = ref(false), actionError = ref('');
const grantOpen = ref(false), grantError = ref(''), grantLocked = ref(false);
const grant = reactive({ email: '', plan: 'monthly', startsAt: '', countsForFallback: false, reason: '' });
const passwordOpen = ref(false), passwordBusy = ref(false), passwordError = ref('');
const passwordForm = reactive({ currentPassword: '', newPassword: '', confirmPassword: '' });
let listSequence = 0, detailSequence = 0, grantPayload;
const date = value => value ? new Intl.DateTimeFormat('zh-CN', { dateStyle: 'medium', timeStyle: 'short', hour12: false }).format(new Date(value)) : '—';
const access = value => ({ free: '免费版', subscription: '订阅中', trial: '试用中', fallback: '永久回退' }[value] || value);
const statusOptions = computed(() => current.value === 'accounts' ? [['active', '正常'], ['disabled', '已停用']] : current.value === 'devices' ? [['active', '已绑定'], ['released', '已释放']] : current.value === 'grants' ? [['active', '未撤销'], ['revoked', '已撤销']] : []);
const grantState = row => row.state === 'revoked' ? '已撤销' : Date.parse(row.startsAt) > Date.parse(overview.value?.serverTime || new Date().toISOString()) ? '待生效' : Date.parse(row.endsAt) <= Date.parse(overview.value?.serverTime || new Date().toISOString()) ? '已到期' : '生效中';
const metrics = computed(() => [
  { name: '注册用户', value: overview.value?.accounts, note: '累计注册账户', icon: User },
  { name: '正常账户', value: overview.value?.activeAccounts, note: '当前可登录账户', icon: CircleCheck },
  { name: '授权设备', value: overview.value?.devices, note: '当前占用授权席位', icon: Monitor },
  { name: '订阅覆盖账户', value: overview.value?.subscriptions, note: '含付费与手动订阅', icon: Key },
]);
function resetPasswordForm() { Object.assign(passwordForm, { currentPassword: '', newPassword: '', confirmPassword: '' }); passwordError.value = ''; }
function clearSession() { operator.value = ''; rows.value = []; detail.value = null; detailOpen.value = false; action.value = null; grantOpen.value = false; passwordOpen.value = false; resetPasswordForm(); overview.value = null; ++listSequence; ++detailSequence; }
onUnauthorized(clearSession);
async function signIn() {
  loginError.value = ''; loginBusy.value = true;
  try { const result = await api('login', login, { quiet: true }); operator.value = result.username; login.password = ''; await loadOverview(); if (current.value !== 'overview') await loadList(); }
  catch (error) { loginError.value = error.message; } finally { loginBusy.value = false; }
}
async function signOut() {
  try { await api('logout', {}); clearSession(); }
  catch (error) { ElMessage.error(error.message); }
}
function openPassword() { resetPasswordForm(); passwordOpen.value = true; }
async function changePassword() {
  if (passwordBusy.value) return;
  passwordError.value = '';
  if (!passwordForm.currentPassword) { passwordError.value = '请输入当前密码'; return; }
  if (passwordForm.newPassword.length < 12 || passwordForm.newPassword.length > 128 || new TextEncoder().encode(passwordForm.newPassword).length > 512) { passwordError.value = '新密码需要 12–128 个字符'; return; }
  if (passwordForm.newPassword !== passwordForm.confirmPassword) { passwordError.value = '两次输入的新密码不一致'; return; }
  passwordBusy.value = true;
  try {
    const username = operator.value;
    await api('password', { ...passwordForm });
    clearSession(); login.username = username; login.password = ''; loginError.value = '';
    ElMessage.success('密码已修改，请使用新密码重新登录');
  } catch (error) { if (operator.value) passwordError.value = error.message; else loginError.value = error.message; }
  finally { passwordBusy.value = false; }
}
async function loadOverview() {
  overviewBusy.value = true; overviewError.value = '';
  try { const result = await api('overview'); if (operator.value) overview.value = result; }
  catch (error) { overviewError.value = error.message; } finally { overviewBusy.value = false; }
}
async function loadList() {
  if (!operator.value || current.value === 'overview') return;
  const sequence = ++listSequence, target = current.value; loading.value = true; listError.value = '';
  try { const result = await api(target + '/search', { q: query.value, state: state.value, page: page.value, pageSize: pageSize.value }); if (sequence === listSequence) { rows.value = result.items; total.value = result.total; } }
  catch (error) { if (sequence === listSequence) { rows.value = []; total.value = 0; listError.value = error.message; } }
  finally { if (sequence === listSequence) loading.value = false; }
}
function search() { page.value = 1; loadList(); }
watch(current, () => { ++listSequence; query.value = ''; state.value = ''; page.value = 1; rows.value = []; total.value = 0; listError.value = ''; loading.value = false; current.value === 'overview' ? loadOverview() : loadList(); });
async function openDetail(email) {
  const sequence = ++detailSequence; detailOpen.value = true; detail.value = null; detailError.value = ''; detailBusy.value = true;
  try { const result = await api('accounts/detail', { email }); if (sequence === detailSequence && operator.value) detail.value = result; }
  catch (error) { if (sequence === detailSequence) detailError.value = error.message; }
  finally { if (sequence === detailSequence) detailBusy.value = false; }
}
function openAction(kind, row) { action.value = { kind, row: { ...row } }; reason.value = ''; actionError.value = ''; }
async function refreshAfterChange() { await Promise.all([loadOverview(), loadList()]); if (detailOpen.value && detail.value) await openDetail(detail.value.account.email); }
async function confirmAction() {
  if (!reason.value.trim()) { actionError.value = '请填写操作原因'; return; }
  saving.value = true; actionError.value = '';
  const { kind, row } = action.value;
  try {
    if (kind === 'state') await api('accounts/state', { id: row.id, state: row.state === 'active' ? 'disabled' : 'active', reason: reason.value });
    else if (kind === 'release') await api('devices/release', { id: row.id, reason: reason.value });
    else await api('grants/revoke', { email: row.email, grantId: row.id, reason: reason.value });
    action.value = null; ElMessage.success('操作已完成'); await refreshAfterChange();
  } catch (error) { actionError.value = error.message; } finally { saving.value = false; }
}
function openGrant(email = '') {
  Object.assign(grant, { email, plan: 'monthly', startsAt: '', countsForFallback: false, reason: '' });
  grantPayload = undefined; grantLocked.value = false; grantError.value = ''; grantOpen.value = true;
}
async function createGrant() {
  grantError.value = '';
  if (!grantPayload) {
    if (!grant.email.trim() || !grant.reason.trim()) { grantError.value = '请填写账户邮箱和授予原因'; return; }
    if (grant.startsAt && !Number.isFinite(new Date(grant.startsAt).getTime())) { grantError.value = '请选择有效的生效时间'; return; }
    grantPayload = { email: grant.email.trim(), plan: grant.plan, countsForFallback: grant.countsForFallback, reason: grant.reason, requestId: crypto.randomUUID(), ...(grant.startsAt ? { startsAt: new Date(grant.startsAt).toISOString() } : {}) };
  }
  grantLocked.value = true; saving.value = true;
  try { await api('grants/create', grantPayload); grantOpen.value = false; ElMessage.success('订阅已授予'); await refreshAfterChange(); }
  catch (error) { grantError.value = error.message + '。重试会沿用本次授予编号。'; } finally { saving.value = false; }
}
onMounted(async () => { try { const session = await api('session', undefined, { quiet: true }); operator.value = session.username; await loadOverview(); } catch { /* Sign in explicitly; never retain credentials in browser storage. */ } finally { initializing.value = false; } });
</script>

<template>
  <div v-if="initializing" class="boot" v-loading="true" element-loading-text="正在连接管理后台"></div>
  <main v-else-if="!operator" class="login-page">
    <div class="login-brand"><span class="brand-mark"><el-icon><Grid /></el-icon></span> 启动台 <span class="subtle">/ 管理后台</span></div>
    <section class="login-panel">
      <p class="eyebrow">LAUNCHPAD ADMIN</p><h1>管理，从这里开始。</h1><p class="muted">登录以管理用户、授权设备和订阅。</p>
      <el-alert v-if="loginError" :title="loginError" type="error" :closable="false" show-icon />
      <el-form label-position="top" @submit.prevent="signIn">
        <el-form-item label="管理员账号"><el-input v-model="login.username" placeholder="输入管理员账号" autocomplete="username" size="large" :disabled="loginBusy" /></el-form-item>
        <el-form-item label="密码"><el-input v-model="login.password" type="password" show-password placeholder="输入管理员密码" autocomplete="current-password" size="large" :disabled="loginBusy" /></el-form-item>
        <el-button type="primary" native-type="submit" size="large" class="login-submit" :loading="loginBusy">登录后台 <el-icon><ArrowRight /></el-icon></el-button>
      </el-form>
    </section>
    <footer class="login-footer">启动台 · 让每一次连接，更简单。</footer>
  </main>
  <div v-else class="workspace">
    <aside class="sidebar">
      <a class="brand" href="#" @click.prevent="current = 'overview'"><span class="brand-mark"><el-icon><Grid /></el-icon></span><span>启动台<small>管理后台</small></span></a>
      <p class="nav-label">工作空间</p>
      <nav aria-label="后台导航"><button v-for="item in sections" :key="item.id" :class="{ selected: current === item.id }" @click="current = item.id"><el-icon><component :is="item.icon" /></el-icon>{{ item.name }}<span v-if="current === item.id" class="nav-dot"></span></button></nav>
      <div class="sidebar-footer"><span class="status-dot good"></span><div>账户与授权服务<small>Launchpad Console</small></div></div>
    </aside>
    <div class="main-column">
      <header class="topbar"><div class="breadcrumb">工作空间 <span>/</span> <b>{{ section.name }}</b></div><div class="operator"><span class="avatar">{{ operator.slice(0, 1).toUpperCase() }}</span>{{ operator }}<el-button text :icon="Key" aria-label="修改管理员密码" @click="openPassword">修改密码</el-button><el-button text :icon="SwitchButton" aria-label="退出登录" @click="signOut">退出</el-button></div></header>
      <main class="content">
        <div class="page-heading"><div><p class="eyebrow">{{ current === 'overview' ? 'WORKSPACE OVERVIEW' : 'LAUNCHPAD MANAGEMENT' }}</p><h1>{{ section.name }}</h1><p class="muted">{{ section.description }}</p></div><div class="heading-actions"><el-button :icon="Refresh" :loading="overviewBusy || loading" @click="current === 'overview' ? loadOverview() : loadList()">刷新</el-button><el-button v-if="current === 'grants'" type="primary" :icon="Plus" @click="openGrant()">授予订阅</el-button></div></div>
        <template v-if="current === 'overview'">
          <el-alert v-if="overviewError" :title="overviewError" type="error" show-icon :closable="false" />
          <div class="metrics" v-loading="overviewBusy"><div v-for="metric in metrics" :key="metric.name" class="metric"><div class="metric-label">{{ metric.name }}<el-icon><component :is="metric.icon" /></el-icon></div><strong>{{ metric.value ?? '—' }}</strong><small>{{ metric.note }}</small></div></div>
          <section class="overview-section"><div class="section-heading"><h2>管理工作台</h2><span class="muted">常用入口</span></div><div class="quick-links"><button v-for="item in sections.slice(1, 4)" :key="item.id" @click="current = item.id"><el-icon class="quick-icon"><component :is="item.icon" /></el-icon><h3>{{ item.name }}</h3><p>{{ item.description }}</p><span>进入管理 <el-icon><ArrowRight /></el-icon></span></button></div></section>
          <section class="service-note"><el-icon><CircleCheck /></el-icon><div><h3>权益变更，始终有迹可循</h3><p>授予与撤销会保留记录。设备联网刷新后同步新权益；已签发的离线授权按原有效期处理。</p></div><span class="muted">数据更新于 {{ date(overview?.serverTime) }}</span></section>
        </template>
        <section v-else class="table-panel">
          <div class="table-toolbar"><el-form class="search-form" @submit.prevent="search"><el-input v-model="query" :prefix-icon="Search" :placeholder="current === 'devices' ? '搜索设备名称、编号或用户邮箱' : current === 'audit' ? '搜索邮箱或操作类型' : '搜索用户邮箱或编号'" clearable aria-label="搜索" @clear="search" /><el-select v-if="statusOptions.length" v-model="state" placeholder="全部状态" clearable aria-label="状态筛选" @change="search"><el-option v-for="option in statusOptions" :key="option[0]" :label="option[1]" :value="option[0]" /></el-select><el-button native-type="submit">查询</el-button></el-form><span class="record-count">共 {{ total }} 条记录</span></div>
          <el-alert v-if="listError" :title="listError" type="error" show-icon :closable="false" />
          <el-table v-loading="loading" :data="rows" :row-key="row => row.id" empty-text="暂无符合条件的记录" class="records-table">
            <el-table-column v-if="current !== 'devices' && current !== 'audit'" label="用户账户" min-width="230"><template #default="{ row }"><button class="text-link account-link" @click="openDetail(row.email)"><span class="small-avatar">{{ row.email.slice(0, 1).toUpperCase() }}</span>{{ row.email }}</button><small class="row-secondary mono">{{ row.id }}</small></template></el-table-column>
            <template v-if="current === 'accounts'">
              <el-table-column label="状态" width="110"><template #default="{ row }"><span class="status"><i class="status-dot" :class="{ good: row.state === 'active' }"></i>{{ row.state === 'active' ? '正常' : '已停用' }}</span></template></el-table-column>
              <el-table-column label="授权席位" width="110"><template #default="{ row }"><span class="numbers">{{ row.seatsUsed }} <span class="subtle">/ 3</span></span></template></el-table-column>
              <el-table-column label="注册时间" min-width="170"><template #default="{ row }">{{ date(row.createdAt) }}</template></el-table-column>
              <el-table-column label="操作" width="150" fixed="right"><template #default="{ row }"><el-button link @click="openDetail(row.email)">详情</el-button><el-button link :class="{ 'danger-link': row.state === 'active' }" @click="openAction('state', row)">{{ row.state === 'active' ? '停用' : '启用' }}</el-button></template></el-table-column>
            </template>
            <template v-if="current === 'devices'">
              <el-table-column label="设备" min-width="220"><template #default="{ row }"><strong class="device-name">{{ row.name }}</strong><small class="row-secondary mono">{{ row.id }}</small></template></el-table-column>
              <el-table-column label="所属用户" min-width="210"><template #default="{ row }"><button class="text-link" @click="openDetail(row.email)">{{ row.email }}</button></template></el-table-column>
              <el-table-column label="状态" width="110"><template #default="{ row }"><span class="status"><i class="status-dot" :class="{ good: row.state === 'active' }"></i>{{ row.state === 'active' ? '已绑定' : '已释放' }}</span></template></el-table-column>
              <el-table-column label="最近刷新授权" min-width="170"><template #default="{ row }">{{ date(row.lastSeenAt) }}</template></el-table-column>
              <el-table-column label="操作" width="110" fixed="right"><template #default="{ row }"><el-button link :disabled="row.state !== 'active'" @click="openAction('release', row)">释放席位</el-button></template></el-table-column>
            </template>
            <template v-if="current === 'grants'">
              <el-table-column label="订阅" width="85"><template #default="{ row }">{{ row.plan === 'annual' ? '年期' : '月期' }}</template></el-table-column>
              <el-table-column label="状态" width="100"><template #default="{ row }"><span class="status"><i class="status-dot" :class="{ good: grantState(row) === '生效中' }"></i>{{ grantState(row) }}</span></template></el-table-column>
              <el-table-column label="覆盖时间" min-width="195"><template #default="{ row }"><span>{{ date(row.startsAt) }}</span><small class="row-secondary">至 {{ date(row.endsAt) }}</small></template></el-table-column>
              <el-table-column label="授予说明" min-width="160"><template #default="{ row }">{{ row.reason }}<small class="row-secondary">{{ row.operator }} · {{ row.countsForFallback ? '计入回退资格' : '不计入回退资格' }}</small></template></el-table-column>
              <el-table-column label="操作" width="90" fixed="right"><template #default="{ row }"><el-button link :disabled="row.state !== 'active'" @click="openAction('revoke', row)">撤销</el-button></template></el-table-column>
            </template>
            <template v-if="current === 'audit'">
              <el-table-column label="时间" min-width="170"><template #default="{ row }">{{ date(row.at) }}</template></el-table-column>
              <el-table-column prop="email" label="用户" min-width="200" />
              <el-table-column prop="action" label="操作类型" min-width="200" />
              <el-table-column prop="target" label="关联信息" min-width="320" show-overflow-tooltip />
            </template>
          </el-table>
          <div class="table-footer"><span class="muted">{{ current === 'devices' ? '授权设备状态不代表设备当前在线。' : current === 'grants' ? '此列表展示手动授予的订阅记录。' : '所有时间均以浏览器所在时区显示。' }}</span><el-pagination v-model:current-page="page" v-model:page-size="pageSize" :total="total" :page-sizes="[10, 20, 50]" layout="sizes, prev, pager, next" @current-change="loadList" @size-change="search" /></div>
        </section>
        <footer class="content-footer"><span>启动台管理后台</span><span>Launchpad · {{ new Date().getFullYear() }}</span></footer>
      </main>
    </div>
    <el-dialog v-model="passwordOpen" title="修改管理员密码" width="min(480px, 92vw)" :close-on-click-modal="false" :close-on-press-escape="!passwordBusy" :show-close="!passwordBusy" @closed="resetPasswordForm">
      <p class="muted grant-intro">新密码需要 12–128 个字符。修改后所有后台会话失效，请重新登录。</p>
      <el-alert v-if="passwordError" :title="passwordError" type="error" :closable="false" show-icon />
      <el-form id="admin-password-form" label-position="top" :disabled="passwordBusy" @submit.prevent="changePassword">
        <el-form-item label="当前密码" required><el-input v-model="passwordForm.currentPassword" type="password" show-password autocomplete="current-password" maxlength="128" placeholder="输入当前密码" /></el-form-item>
        <el-form-item label="新密码" required><el-input v-model="passwordForm.newPassword" type="password" show-password autocomplete="new-password" maxlength="128" placeholder="至少 12 个字符" /></el-form-item>
        <el-form-item label="确认新密码" required><el-input v-model="passwordForm.confirmPassword" type="password" show-password autocomplete="new-password" maxlength="128" placeholder="再次输入新密码" /></el-form-item>
      </el-form>
      <template #footer><el-button :disabled="passwordBusy" @click="passwordOpen = false">取消</el-button><el-button type="primary" native-type="submit" form="admin-password-form" :loading="passwordBusy">确认修改</el-button></template>
    </el-dialog>
    <el-drawer v-model="detailOpen" title="用户详情" size="min(680px, 100vw)" @closed="++detailSequence">
      <div v-loading="detailBusy" class="detail-content"><el-alert v-if="detailError" :title="detailError" type="error" :closable="false" />
        <template v-if="detail"><div class="detail-heading"><span class="avatar large">{{ detail.account.email.slice(0, 1).toUpperCase() }}</span><div><h2>{{ detail.account.email }}</h2><p class="muted">{{ detail.account.state === 'active' ? '正常账户' : '已停用' }} · {{ access(detail.account.entitlement.access) }}</p></div></div>
          <el-descriptions :column="1"><el-descriptions-item label="账户编号"><span class="mono">{{ detail.account.id }}</span></el-descriptions-item><el-descriptions-item label="注册时间">{{ date(detail.account.createdAt) }}</el-descriptions-item><el-descriptions-item label="订阅截止">{{ date(detail.account.entitlement.subscription.endsAt) }}</el-descriptions-item><el-descriptions-item label="授权席位">{{ detail.account.seatsUsed }} / {{ detail.account.seatLimit }}</el-descriptions-item></el-descriptions>
          <div class="detail-actions"><el-button type="primary" :disabled="detail.account.state !== 'active'" @click="openGrant(detail.account.email)">授予订阅</el-button><el-button @click="openAction('state', detail.account)">{{ detail.account.state === 'active' ? '停用账户' : '启用账户' }}</el-button></div>
          <h3 class="detail-section-title">授权设备</h3><el-empty v-if="!detail.account.devices.length" description="尚未激活设备" :image-size="60" /><div v-for="device in detail.account.devices" :key="device.id" class="detail-row"><div><strong>{{ device.name }}</strong><small>{{ device.state === 'active' ? '已绑定' : '已释放' }} · {{ date(device.lastSeenAt) }}</small></div><el-button link :disabled="device.state !== 'active'" @click="openAction('release', device)">释放席位</el-button></div>
          <h3 class="detail-section-title">手动订阅 <span class="subtle">最近 100 条</span></h3><el-empty v-if="!detail.grants.length" description="暂无授予记录" :image-size="60" /><div v-for="item in detail.grants" :key="item.id" class="detail-row"><div><strong>{{ item.plan === 'annual' ? '年期订阅' : '月期订阅' }} · {{ grantState(item) }}</strong><small>{{ date(item.startsAt) }} — {{ date(item.endsAt) }}</small><small>{{ item.operator }} · {{ item.reason }}</small><small v-if="item.revokedAt">撤销：{{ item.revokedBy }} · {{ item.revokeReason }}</small></div><el-button link :disabled="item.state !== 'active'" @click="openAction('revoke', { ...item, email: detail.account.email })">撤销</el-button></div>
        </template>
      </div>
    </el-drawer>
    <el-dialog :model-value="!!action" :title="action?.kind === 'state' ? (action.row.state === 'active' ? '停用账户' : '启用账户') : action?.kind === 'release' ? '释放设备席位' : '撤销订阅'" width="min(480px, 92vw)" :close-on-click-modal="false" :close-on-press-escape="!saving" :show-close="!saving" @close="action = null">
      <template v-if="action"><p class="action-target">{{ action.row.email || action.row.name }}</p><p class="muted action-explanation">{{ action.kind === 'state' ? '此操作将使现有登录失效，并在设备刷新时同步账户状态。' : action.kind === 'release' ? '释放后可激活其他设备。已签发的离线授权在原有效期内仍可能可用。' : '只撤销这条手动订阅，保留其他订阅与付款记录。' }}</p><el-alert v-if="actionError" :title="actionError" type="error" :closable="false" /><el-input v-model="reason" type="textarea" :rows="3" maxlength="300" show-word-limit placeholder="填写本次操作的原因" :disabled="saving" aria-label="操作原因" /></template>
      <template #footer><el-button :disabled="saving" @click="action = null">取消</el-button><el-button type="primary" :loading="saving" @click="confirmAction">确认操作</el-button></template>
    </el-dialog>
    <el-dialog v-model="grantOpen" title="授予订阅" width="min(520px, 92vw)" :close-on-click-modal="false" :close-on-press-escape="!saving" :show-close="!saving">
      <p class="muted grant-intro">为已注册账户添加订阅覆盖，操作会保留授予记录。</p><el-alert v-if="grantError" :title="grantError" type="error" :closable="false" />
      <el-form label-position="top" :disabled="saving || grantLocked"><el-form-item label="用户邮箱" required><el-input v-model="grant.email" placeholder="输入已注册的账户邮箱" /></el-form-item><el-form-item label="订阅周期"><el-radio-group v-model="grant.plan"><el-radio-button value="monthly">一个自然月</el-radio-button><el-radio-button value="annual">一个自然年</el-radio-button></el-radio-group></el-form-item><el-form-item label="生效时间"><el-date-picker v-model="grant.startsAt" type="datetime" placeholder="留空即刻生效" style="width: 100%" /><small class="muted field-hint">延续已有订阅时，请设置为原订阅截止时间。</small></el-form-item><el-form-item label="回退资格"><el-checkbox v-model="grant.countsForFallback">计入永久回退资格</el-checkbox><small class="muted field-hint">赠送和测试通常无需勾选；勾选后按现有规则累计资格。</small></el-form-item><el-form-item label="授予原因" required><el-input v-model="grant.reason" type="textarea" :rows="3" maxlength="300" show-word-limit placeholder="例如：用户体验测试" /></el-form-item></el-form>
      <template #footer><el-button :disabled="saving" @click="grantOpen = false">取消</el-button><el-button type="primary" :loading="saving" @click="createGrant">{{ grantLocked ? '重试本次授予' : '确认授予' }}</el-button></template>
    </el-dialog>
  </div>
</template>
