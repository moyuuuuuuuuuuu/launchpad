<template>
  <PageHeading title="在线会话" description="查看有效的登录会话，必要时强制退出指定会话。" />
  <section class="page-panel"><ListFilters v-model:q="query.q" :show-status="false" :loading="loading" placeholder="搜索管理员账号或IP" @search="load(true)" @reset="reset" />
    <div class="table-toolbar"><h2>有效会话 <span class="count-pill">{{ total }}</span></h2><ElButton text :icon="Refresh" aria-label="刷新列表" @click="load()" /></div>
    <PageTable :data="items" :loading="loading" :page="query.page" :page-size="query.pageSize" :total="total" @page="query.page = $event; load()" @size="query.pageSize = $event; load(true)">
      <ElTableColumn label="管理员" min-width="170"><template #default="{ row }"><div class="row-identity"><span class="avatar">{{ row.display_name.slice(0, 1) }}</span><div><strong>{{ row.display_name }}</strong><small>{{ row.username }}</small></div></div></template></ElTableColumn><ElTableColumn label="来源IP" prop="ip" min-width="140" /><ElTableColumn label="客户端" prop="user_agent" min-width="200" show-overflow-tooltip />
      <ElTableColumn label="登录时间" min-width="170"><template #default="{ row }">{{ formatTime(row.created_at) }}</template></ElTableColumn><ElTableColumn label="最近访问" min-width="170"><template #default="{ row }">{{ formatTime(row.last_seen_at) }}</template></ElTableColumn><ElTableColumn label="失效时间" min-width="170"><template #default="{ row }">{{ formatTime(row.expires_at) }}</template></ElTableColumn>
      <ElTableColumn v-if="auth.can('sessions.write')" label="操作" width="130" fixed="right"><template #default="{ row }"><ElTag v-if="row.is_current" size="small" type="info">当前会话</ElTag><ElButton v-else link type="danger" @click="revoke(row as Session)">强制退出</ElButton></template></ElTableColumn>
    </PageTable>
  </section>
</template>
<script setup lang="ts">
import { Refresh } from '@element-plus/icons-vue'; import PageHeading from '@/components/PageHeading.vue'; import PageTable from '@/components/PageTable.vue'; import ListFilters from '@/components/ListFilters.vue'; import { useList, confirmDelete, formatTime } from '@/composables'; import { useAuth } from '@/store/auth'; import { api } from '@/api'; import type { Session } from '@/types';
const auth = useAuth(); const { items, total, loading, query, load, reset } = useList<Session>('/sessions');
function revoke(row: Session) { return confirmDelete(`确定强制退出「${row.display_name}」在 ${row.ip} 的会话？`, () => api(`/sessions/${row.id}`, { method: 'DELETE' }), load); }
</script>
