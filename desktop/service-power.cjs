// Keep a locked Mac reachable without preventing the display from sleeping.
exports.createServicePower = function (blocker) {
  let id;
  return {
    get active() { return id !== undefined && blocker.isStarted(id); },
    update(enabled) {
      if (enabled && (id === undefined || !blocker.isStarted(id))) id = blocker.start('prevent-app-suspension');
      if (!enabled && id !== undefined) { blocker.stop(id); id = undefined; }
    }
  };
};
