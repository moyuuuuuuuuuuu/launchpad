(function (target) {
  class VolumeSync {
    constructor({ send, confirm = () => {}, error = () => {}, changed = () => {}, interval = 80 }) { Object.assign(this, { send, confirm, error, changed, interval }); this.latest = null; this.sending = null; this.timer = null; this.lastSent = 0; }
    get active() { return !!(this.latest || this.sending || this.timer); }
    activeFor(id) { return this.latest?.target?.id === id || this.sending?.target?.id === id; }
    push(value, target, final = false) {
      if (!target) return;
      this.latest = { value: Math.max(0, Math.min(100, Math.round(value))), target, final };
      this.changed(); if (this.sending) return;
      clearTimeout(this.timer);
      this.timer = setTimeout(() => this.flush(), final ? 0 : Math.max(0, this.interval - (Date.now() - this.lastSent)));
    }
    async flush() {
      clearTimeout(this.timer); this.timer = null;
      if (this.sending || !this.latest) return;
      const item = this.latest; this.latest = null; this.sending = item; this.lastSent = Date.now();
      try { await this.send(item.target, item.value); this.confirm(item.target, item.value); }
      catch (error) { if (this.latest?.target.id === item.target.id) this.latest = null; this.error(item.target, error); }
      finally { this.sending = null; this.changed(); if (this.latest) this.timer = setTimeout(() => this.flush(), this.latest.final ? 0 : Math.max(0, this.interval - (Date.now() - this.lastSent))); }
    }
  }
  target.VolumeSync = VolumeSync; if (typeof module !== 'undefined') module.exports = VolumeSync;
})(typeof window === 'undefined' ? globalThis : window);
