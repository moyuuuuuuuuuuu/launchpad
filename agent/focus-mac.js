ObjC.import('AppKit');
function run(argv) {
  const location = argv[0];
  const bundle = $.NSBundle.bundleWithURL($.NSURL.fileURLWithPath(location));
  const identifier = bundle.bundleIdentifier.js;
  if (!identifier) throw new Error('无法识别应用');
  const running = $.NSRunningApplication.runningApplicationsWithBundleIdentifier(identifier);
  let mode = 'launched';
  if (running.count > 0) {
    mode = 'activated';
    const target = running.objectAtIndex(0); target.unhide; target.activateWithOptions(3);
  }
  return JSON.stringify({ mode: mode });
}
