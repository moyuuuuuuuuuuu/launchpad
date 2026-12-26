export function useCommon() {
  return { scrollToTop: () => document.getElementById('app-main')?.scrollTo({ top: 0, behavior: 'smooth' }) };
}
