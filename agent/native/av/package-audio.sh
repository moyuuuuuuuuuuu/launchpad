#!/bin/sh
set -eu
cd "$(dirname "$0")"
test -f LaunchpadAudio.driver/Contents/MacOS/LaunchpadAudio
stage="$(mktemp -d "${TMPDIR:-/tmp}/launchpad-audio-pkg.XXXXXX")"
trap 'rm -rf "$stage"' EXIT HUP INT TERM
mkdir -p "$stage/root/Library/Audio/Plug-Ins/HAL" "$stage/scripts" build
COPYFILE_DISABLE=1 cp -R -X LaunchpadAudio.driver "$stage/root/Library/Audio/Plug-Ins/HAL/"
cat > "$stage/scripts/postinstall" <<'POSTINSTALL'
#!/bin/sh
# The installer has administrator authorization; reloading briefly interrupts Mac audio.
/bin/launchctl kickstart -k system/com.apple.audio.coreaudiod || true
exit 0
POSTINSTALL
chmod 755 "$stage/scripts/postinstall"
pkgbuild --root "$stage/root" --scripts "$stage/scripts" --install-location / \
  --identifier com.moyuu.launchpad.audio-driver --version 1.0.0 build/LaunchpadAudio-1.0.0.pkg
