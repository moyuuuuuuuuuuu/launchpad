<template>
  <div class="statistics-dashboard">
    <PageHeading title="数据统计" description="查看用户、设备和订阅规模，以及变化趋势与分布。">
      <div class="statistics-controls">
        <ElRadioGroup v-model="quickRange" size="small" aria-label="快捷日期" @change="selectRange"><ElRadioButton :value="7">7天</ElRadioButton><ElRadioButton :value="30">30天</ElRadioButton><ElRadioButton :value="90">90天</ElRadioButton></ElRadioGroup>
        <ElDatePicker v-model="dateRange" type="daterange" value-format="YYYY-MM-DD" range-separator="至" start-placeholder="开始日期" end-placeholder="结束日期" :clearable="false" :disabled-date="futureDate" aria-label="统计日期范围" @change="customRange" />
        <ElButton :icon="Refresh" :loading="loading" @click="load">刷新</ElButton>
      </div>
    </PageHeading>
    <ElAlert v-if="error" :title="error" type="error" :closable="false" show-icon class="statistics-error" />
    <div class="scale-heading"><span>当前规模</span><time v-if="data" :datetime="data.serverTime">截至 {{ formatTime(data.serverTime) }}</time><span v-else>{{ loading ? '正在读取数据…' : '数据暂不可用' }}</span></div>
    <section class="metrics statistics-metrics" aria-label="当前统计指标">
      <article v-for="metric in metrics" :key="metric.label" class="metric-card" :class="metric.tone">
        <div class="metric-heading"><span>{{ metric.label }}</span><span class="metric-icon"><ElIcon :size="19"><component :is="metric.icon" /></ElIcon></span></div>
        <div class="metric-value"><strong>{{ metric.value }}</strong><span>{{ metric.unit }}</span></div>
        <p>{{ metric.caption }}</p>
      </article>
    </section>

    <div class="statistics-main-grid">
      <section class="chart-panel trend-panel" aria-labelledby="trend-title" v-loading="loading">
        <div class="panel-heading"><div><h2 id="trend-title">变化趋势</h2><p>{{ selectedRange }} · 按日统计</p></div><ElRadioGroup v-model="trendMode" size="small" aria-label="趋势口径"><ElRadioButton value="daily">每日新增</ElRadioButton><ElRadioButton value="total">累计数量</ElRadioButton></ElRadioGroup></div>
        <div v-if="data" class="period-totals"><span>区间新增用户 <b>{{ number(data.periodTotals.newUsers) }}</b></span><span>新增设备 <b>{{ number(data.periodTotals.newDevices) }}</b></span><span>新增订阅记录 <b>{{ number(data.periodTotals.newSubscriptions) }}</b></span></div>
        <StatisticsChart v-if="data" :option="trendOption" :height="300" :description="trendMode === 'daily' ? '按日新增用户、新增设备与新增订阅记录折线图' : '用户、设备与订阅历史记录的累计数量折线图'" />
        <div v-else class="chart-empty">{{ loading ? '正在读取趋势数据…' : '趋势数据暂不可用' }}</div>
      </section>
      <section class="chart-panel distribution-panel" aria-labelledby="distribution-title" v-loading="loading">
        <div class="panel-heading"><div><h2 id="distribution-title">订阅占比</h2><p>当前账户的订阅与试用分布</p></div><ElTooltip content="按用户去重。付费订阅优先分类；同时拥有手动授权的用户不会重复计入。其他账户包括免费、过期及永久回退账户。"><ElIcon class="help-icon" :size="16"><InfoFilled /></ElIcon></ElTooltip></div>
        <div v-if="data" class="donut-container"><StatisticsChart :option="distributionOption" :height="215" description="付费订阅、手动授权、试用中与其他账户的占比环形图" /><div class="donut-center"><strong>{{ number(data.summary.subscriptionCoverage) }}<small>%</small></strong><span>{{ data.summary.users ? '订阅覆盖率' : '暂无用户' }}</span></div></div>
        <div v-else class="chart-empty compact">{{ loading ? '正在读取分布数据…' : '分布数据暂不可用' }}</div>
        <ul v-if="data" class="distribution-legend"><li v-for="(item, index) in data.distribution" :key="item.key"><span class="legend-dot" :style="{ background: distributionColors[index] }" /><span class="legend-name">{{ item.label }}</span><b>{{ number(item.value) }}</b><span class="legend-percent">{{ share(item.value) }}%</span></li></ul>
      </section>
    </div>

    <div class="statistics-secondary-grid">
      <section class="chart-panel device-panel" aria-labelledby="device-title" v-loading="loading">
        <div class="panel-heading"><div><h2 id="device-title">设备状态</h2><p>当前已登记设备的授权状态</p></div><span v-if="data" class="panel-count">共 {{ number(data.summary.devices) }} 台</span></div>
        <StatisticsChart v-if="data" :option="deviceOption" :height="210" description="已绑定与已释放设备数量的横向柱状图" />
        <div v-else class="chart-empty compact">{{ loading ? '正在读取设备统计…' : '设备统计暂不可用' }}</div>
        <p class="chart-note">设备总数包含已释放记录；已绑定设备表示占用席位，不代表实时在线。</p>
        <div v-if="data" class="account-state"><span>账户状态</span><span><i class="legend-dot active" />正常 {{ number(data.summary.activeUsers) }}</span><span><i class="legend-dot inactive" />停用 {{ number(data.summary.disabledUsers) }}</span></div>
      </section>
      <section class="chart-panel detail-panel" aria-labelledby="detail-title" v-loading="loading">
        <div class="panel-heading"><div><h2 id="detail-title">统计明细</h2><p>{{ selectedRange }} · 每日数据</p></div><span v-if="data" class="panel-count">{{ data.daily.length }} 天</span></div>
        <ElTable :data="tableRows" :empty-text="loading ? '正在读取…' : '暂无统计数据'" class="statistics-table" :max-height="340">
          <ElTableColumn prop="date" label="日期" min-width="118" />
          <ElTableColumn prop="newUsers" label="新增用户" min-width="92" align="right" />
          <ElTableColumn prop="newDevices" label="新增设备" min-width="92" align="right" />
          <ElTableColumn prop="newSubscriptions" label="新增订阅记录" min-width="118" align="right" />
          <ElTableColumn prop="totalUsers" label="累计用户" min-width="92" align="right" />
          <ElTableColumn prop="totalDevices" label="累计设备" min-width="92" align="right" />
          <ElTableColumn prop="totalSubscriptions" label="累计订阅记录" min-width="118" align="right" />
        </ElTable>
        <ElPagination v-if="data" v-model:current-page="page" :page-size="10" :total="data.daily.length" layout="prev, pager, next" small class="statistics-pagination" />
      </section>
    </div>
    <div class="statistics-footnote"><ElIcon><InfoFilled /></ElIcon><p>新增订阅记录包含已核验付款（含续费）和手动授予，退款或撤销不回减历史新增；当前有效订阅单独计算。统计时区 {{ timezoneLabel }}。</p></div>
  </div>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue';
import { User, Monitor, Key, PieChart as PieIcon, Refresh, InfoFilled } from '@element-plus/icons-vue';
import type { EChartsOption } from 'echarts';
import PageHeading from '@/components/PageHeading.vue';
import StatisticsChart from '@/components/StatisticsChart.vue';
import { api } from '@/api';
import { formatTime } from '@/composables';
import type { StatisticsResult, StatisticsDay } from '@/statistics-types';
const data = ref<StatisticsResult | null>(null), loading = ref(false), error = ref(''), page = ref(1), quickRange = ref<number>(30), trendMode = ref<'daily' | 'total'>('daily');
const tzOffset = new Date().getTimezoneOffset();
const localDate = (date: Date) => `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
function range(days: number): [string, string] { const end = new Date(), start = new Date(end.getFullYear(), end.getMonth(), end.getDate() - days + 1); return [localDate(start), localDate(end)]; }
const dateRange = ref<[string, string]>(range(30));
const futureDate = (date: Date) => date.getTime() > Date.now();
const timezoneLabel = `UTC${tzOffset <= 0 ? '+' : '-'}${String(Math.floor(Math.abs(tzOffset) / 60)).padStart(2, '0')}:${String(Math.abs(tzOffset) % 60).padStart(2, '0')}`;
const number = (value: number | null | undefined) => value == null ? '—' : new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 2 }).format(value);
const selectedRange = computed(() => data.value ? `${data.value.range.dateFrom} 至 ${data.value.range.dateTo}` : dateRange.value.join(' 至 '));
const metrics = computed(() => [
  { label: '用户总数', icon: User, tone: 'blue', value: number(data.value?.summary.users), unit: '位', caption: data.value ? `本区间新增 ${number(data.value.periodTotals.newUsers)} 位用户` : '当前已注册账户' },
  { label: '设备总数', icon: Monitor, tone: 'green', value: number(data.value?.summary.devices), unit: '台', caption: data.value ? `已绑定 ${number(data.value.summary.boundDevices)} · 已释放 ${number(data.value.summary.releasedDevices)}` : '当前已登记设备' },
  { label: '有效订阅用户', icon: Key, tone: 'violet', value: number(data.value?.summary.subscribedUsers), unit: '位', caption: data.value ? `共 ${number(data.value.summary.activeSubscriptionRecords)} 条有效订阅记录，按用户去重` : '有效付费与手动订阅覆盖' },
  { label: '订阅覆盖率', icon: PieIcon, tone: 'amber', value: number(data.value?.summary.subscriptionCoverage), unit: '%', caption: '有效订阅用户 ÷ 用户总数' },
]);
const distributionColors = ['#5d87e7', '#65b3a6', '#d9b36e', '#dfe6f1'];
const share = (value: number) => data.value?.summary.users ? number(Math.round(value / data.value.summary.users * 1000) / 10) : '0';
const axisText = { color: '#7e8b9f', fontSize: 11 };
const trendOption = computed<EChartsOption>(() => {
  const rows = data.value?.daily ?? [], daily = trendMode.value === 'daily';
  const series: { name: string; key: keyof StatisticsDay; color: string }[] = daily ? [{ name: '新增用户', key: 'newUsers', color: '#5d87e7' }, { name: '新增设备', key: 'newDevices', color: '#65b3a6' }, { name: '新增订阅记录', key: 'newSubscriptions', color: '#a08ac8' }] : [{ name: '累计用户', key: 'totalUsers', color: '#5d87e7' }, { name: '累计设备', key: 'totalDevices', color: '#65b3a6' }, { name: '累计订阅记录', key: 'totalSubscriptions', color: '#a08ac8' }];
  return { tooltip: { trigger: 'axis', confine: true }, legend: { bottom: 0, icon: 'roundRect', itemWidth: 12, itemHeight: 4, itemGap: 22, textStyle: { color: '#68798f', fontSize: 11 } }, grid: { top: 20, left: 42, right: 18, bottom: 55 },
    xAxis: { type: 'category', boundaryGap: false, data: rows.map(row => row.date), axisLabel: { ...axisText, formatter: (value: string) => value.slice(5) }, axisTick: { show: false }, axisLine: { lineStyle: { color: '#e5ebf3' } } },
    yAxis: { type: 'value', min: 0, minInterval: 1, splitNumber: 4, axisLabel: axisText, splitLine: { lineStyle: { color: '#eef2f7', type: 'dashed' } } },
    series: series.map(item => ({ name: item.name, type: 'line', data: rows.map(row => Number(row[item.key])), smooth: false, symbol: 'circle', symbolSize: 6, showSymbol: rows.length <= 7, lineStyle: { width: 2.5 }, itemStyle: { color: item.color }, emphasis: { focus: 'series' } })) };
});
const distributionOption = computed<EChartsOption>(() => ({ color: distributionColors, tooltip: { trigger: 'item', confine: true, formatter: '{b}: {c} 位 ({d}%)' }, series: [{ type: 'pie', radius: ['65%', '85%'], center: ['50%', '48%'], label: { show: false }, stillShowZeroSum: false, emptyCircleStyle: { color: '#f1f4f8' }, itemStyle: { borderColor: '#fff', borderWidth: 3 }, emphasis: { scaleSize: 4 }, data: data.value?.distribution.map(item => ({ name: item.label, value: item.value })) ?? [] }] }));
const deviceOption = computed<EChartsOption>(() => ({ tooltip: { trigger: 'axis', axisPointer: { type: 'shadow' }, confine: true }, grid: { top: 20, left: 65, right: 38, bottom: 30 },
  xAxis: { type: 'value', min: 0, minInterval: 1, axisLabel: axisText, splitLine: { lineStyle: { color: '#eef2f7', type: 'dashed' } } },
  yAxis: { type: 'category', inverse: true, data: ['已绑定', '已释放'], axisLabel: { color: '#697990', fontSize: 12 }, axisTick: { show: false }, axisLine: { show: false } },
  series: [{ type: 'bar', barWidth: 19, label: { show: true, position: 'right', color: '#53657e' }, itemStyle: { borderRadius: [0, 3, 3, 0] }, data: [{ value: data.value?.summary.boundDevices ?? 0, itemStyle: { color: '#65b3a6' } }, { value: data.value?.summary.releasedDevices ?? 0, itemStyle: { color: '#cbd6e8' } }] }] }));
const tableRows = computed(() => [...(data.value?.daily ?? [])].reverse().slice((page.value - 1) * 10, page.value * 10));
let controller: AbortController | undefined;
async function load() {
  if (!dateRange.value?.[0] || !dateRange.value?.[1]) return;
  controller?.abort(); const current = new AbortController(); controller = current; loading.value = true; error.value = '';
  try { const query = new URLSearchParams({ dateFrom: dateRange.value[0], dateTo: dateRange.value[1], tzOffset: String(tzOffset) }); const result = await api<StatisticsResult>('/launchpad/statistics?' + query, { signal: current.signal }); if (!current.signal.aborted) { data.value = result; page.value = 1; } }
  catch (e) { if (!current.signal.aborted) error.value = e instanceof Error ? e.message : '统计数据读取失败，请稍后重试'; }
  finally { if (controller === current) loading.value = false; }
}
function selectRange() { dateRange.value = range(quickRange.value); void load(); }
function customRange() { quickRange.value = 0; void load(); }
onMounted(load); onBeforeUnmount(() => controller?.abort());
</script>

<style scoped>
.statistics-dashboard{max-width:1760px;margin:0 auto;color:#293a50}.statistics-dashboard :deep(.page-heading){flex-wrap:wrap;align-items:center}.statistics-controls{display:flex;align-items:center;gap:10px;flex-wrap:wrap}.statistics-controls :deep(.el-date-editor){width:290px;max-width:100%;flex-grow:0}.statistics-error{margin-bottom:18px}.scale-heading{display:flex;align-items:center;justify-content:space-between;gap:12px;margin:0 0 12px;font-size:12px;color:#65778e}.scale-heading>span:first-child{font-weight:500}.scale-heading time{font-size:11px;color:#8290a3}
.statistics-metrics{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:18px;margin-bottom:22px}.metric-card{padding:19px 22px 20px;background:#fff;border:1px solid #e5eaf2;border-radius:6px;--metric-color:#5d83cf;--metric-bg:#eff4fe}.metric-card.green{--metric-color:#488f7b;--metric-bg:#edf7f3}.metric-card.violet{--metric-color:#9275b7;--metric-bg:#f4f0fa}.metric-card.amber{--metric-color:#a48449;--metric-bg:#faf5e9}.metric-heading{display:flex;justify-content:space-between;align-items:center;gap:10px;font-size:13px;color:#64768e}.metric-icon{display:flex;align-items:center;justify-content:center;width:33px;height:33px;border-radius:6px;color:var(--metric-color);background:var(--metric-bg)}.metric-value{display:flex;align-items:baseline;gap:8px;margin:9px 0 13px}.metric-value strong{font-size:35px;line-height:1.15;font-weight:600;letter-spacing:-1px;font-variant-numeric:tabular-nums}.metric-value>span{font-size:12px;color:#8190a3}.metric-card>p{font-size:11px;line-height:1.65;color:#7c8ba0;margin:0}
.statistics-main-grid{display:grid;grid-template-columns:minmax(0,1.8fr) minmax(320px,1fr);gap:22px;margin-bottom:22px;align-items:stretch}.statistics-secondary-grid{display:grid;grid-template-columns:minmax(300px,1fr) minmax(0,2fr);gap:22px;align-items:start}.chart-panel{background:#fff;border:1px solid #e5eaf2;border-radius:6px;padding:0 21px 18px;min-width:0}.panel-heading{display:flex;justify-content:space-between;align-items:center;gap:14px;padding:21px 0 18px}.panel-heading h2{font-size:15px;font-weight:600;line-height:1.5;margin:0}.panel-heading p{font-size:11px;line-height:1.6;color:#8190a3;margin:5px 0 0}.period-totals{display:flex;gap:22px;flex-wrap:wrap;padding:0 0 5px;font-size:11px;line-height:1.6;color:#8190a3}.period-totals b{font-size:13px;font-weight:500;color:#475e80;margin-left:7px;font-variant-numeric:tabular-nums}.help-icon{color:#9ca9ba;flex-shrink:0}.donut-container{position:relative}.donut-center{position:absolute;left:50%;top:48%;transform:translate(-50%,-50%);display:flex;flex-direction:column;align-items:center;gap:7px;pointer-events:none;white-space:nowrap}.donut-center>strong{font-size:29px;letter-spacing:-.7px;font-weight:600;color:#354b6c;font-variant-numeric:tabular-nums}.donut-center small{font-size:14px;font-weight:400;margin-left:2px}.donut-center>span{font-size:11px;color:#8794a7}.distribution-legend{list-style:none;margin:2px 0 0;padding:0}.distribution-legend li{display:flex;align-items:center;gap:8px;font-size:11px;line-height:1.6;padding:7px 0}.legend-dot{display:inline-block;width:7px;height:7px;border-radius:50%;flex:0 0 7px}.legend-name{color:#718197;flex:1}.distribution-legend b{font-size:12px;font-weight:500;color:#4a5e7b;font-variant-numeric:tabular-nums}.legend-percent{width:53px;text-align:right;color:#8a98ab;font-variant-numeric:tabular-nums}.panel-count{font-size:11px;color:#7d8da3;white-space:nowrap}.chart-note{font-size:11px;line-height:1.8;color:#8492a5;margin:2px 0 19px}.account-state{display:flex;align-items:center;gap:15px;padding-top:17px;border-top:1px solid #edf1f6;font-size:11px;color:#75869d;flex-wrap:wrap}.account-state>span{display:inline-flex;align-items:center;gap:5px}.account-state>span:first-child{margin-right:auto}.legend-dot.active{background:#65b3a6}.legend-dot.inactive{background:#cbd6e8}.statistics-table{font-variant-numeric:tabular-nums}.statistics-table :deep(th.el-table__cell){height:40px}.statistics-table :deep(td.el-table__cell){height:42px;font-size:12px}.statistics-pagination{display:flex;justify-content:flex-end;padding-top:17px}.chart-empty{display:flex;align-items:center;justify-content:center;min-height:330px;font-size:12px;color:#8998ad}.chart-empty.compact{min-height:240px}.statistics-footnote{display:flex;align-items:flex-start;gap:7px;color:#8290a4;font-size:11px;line-height:1.8;margin-top:17px}.statistics-footnote>.el-icon{margin-top:3px;flex-shrink:0}.statistics-footnote p{margin:0}
@media(min-width:1800px){.metric-card{padding:22px 27px}.metric-value strong{font-size:39px}.chart-panel{padding-left:25px;padding-right:25px}}
@media(max-width:1200px){.statistics-main-grid{grid-template-columns:minmax(0,1.5fr) minmax(290px,1fr);gap:18px}.statistics-secondary-grid{grid-template-columns:1fr;gap:18px}.device-panel :deep(.statistics-chart){height:190px!important}.chart-panel{padding-left:18px;padding-right:18px}.statistics-metrics{gap:12px}.metric-card{padding:16px}.period-totals{gap:13px}}
@media(max-width:980px){.statistics-main-grid{grid-template-columns:1fr}.distribution-panel{display:grid;grid-template-columns:1fr 1fr;column-gap:20px}.distribution-panel>.panel-heading{grid-column:1/-1}.distribution-legend{align-self:center}.metric-heading{font-size:12px}}
@media(max-width:700px){.statistics-dashboard :deep(.page-actions){width:100%}.statistics-controls{width:100%;gap:10px}.statistics-controls :deep(.el-date-editor){order:3;width:100%!important;flex-basis:100%}.statistics-controls>.el-button{margin-left:auto}.statistics-metrics{grid-template-columns:repeat(2,minmax(0,1fr));gap:12px;margin-bottom:16px}.metric-card{padding:14px 15px 16px}.metric-icon{width:28px;height:28px}.metric-value strong{font-size:30px}.metric-value{margin:9px 0 10px}.metric-card>p{font-size:10px}.scale-heading{font-size:11px}.scale-heading time{font-size:10px}.statistics-main-grid{margin-bottom:16px;gap:16px}.statistics-secondary-grid{gap:16px}.chart-panel{padding-left:15px;padding-right:15px}.panel-heading{padding-top:18px;align-items:flex-start;flex-wrap:wrap}.panel-heading h2{font-size:14px}.period-totals{gap:8px 13px;font-size:10px}.period-totals b{margin-left:3px}.trend-panel :deep(.statistics-chart){height:270px!important}.distribution-panel{column-gap:6px}.distribution-panel :deep(.statistics-chart){height:200px!important}.donut-center>strong{font-size:24px}.distribution-legend li{font-size:10px;gap:5px}.legend-percent{width:40px}.legend-dot{width:6px;height:6px;flex-basis:6px}.chart-note,.statistics-footnote{font-size:10px}}
</style>
