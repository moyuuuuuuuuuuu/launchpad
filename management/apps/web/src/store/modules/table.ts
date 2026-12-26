import { defineStore } from 'pinia';
import { ref } from 'vue';
export const useTableStore = defineStore('table', () => ({
  tableSize: ref<'default' | 'small' | 'large'>('default'), isZebra: ref(false), isBorder: ref(false),
  isHeaderBackground: ref(true), isFullScreen: ref(false),
}));
