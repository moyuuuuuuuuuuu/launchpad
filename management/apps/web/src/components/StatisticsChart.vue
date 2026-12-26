<template><div ref="host" class="statistics-chart" :style="{ height: height + 'px' }" role="img" :aria-label="description" /></template>
<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { init, use, type EChartsType } from 'echarts/core';
import { LineChart, PieChart, BarChart } from 'echarts/charts';
import { GridComponent, TooltipComponent, LegendComponent, AriaComponent } from 'echarts/components';
import { CanvasRenderer } from 'echarts/renderers';
import type { EChartsOption } from 'echarts';
use([LineChart, PieChart, BarChart, GridComponent, TooltipComponent, LegendComponent, AriaComponent, CanvasRenderer]);
const props = withDefaults(defineProps<{ option: EChartsOption; description: string; height?: number }>(), { height: 320 });
const host = ref<HTMLElement>(); let chart: EChartsType | undefined, observer: ResizeObserver | undefined, frame = 0;
function render() { chart?.setOption({ ...props.option, animation: false, aria: { enabled: true, label: { description: props.description } } }, { notMerge: true }); }
onMounted(() => {
  chart = init(host.value!); render();
  observer = new ResizeObserver(() => { cancelAnimationFrame(frame); frame = requestAnimationFrame(() => chart?.resize()); });
  observer.observe(host.value!);
});
watch(() => props.option, render, { deep: true, flush: 'post' });
onBeforeUnmount(() => { cancelAnimationFrame(frame); observer?.disconnect(); chart?.dispose(); chart = undefined; });
</script>
<style scoped>.statistics-chart{width:100%;min-width:0;overflow:hidden}</style>
