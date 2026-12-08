#!/bin/sh
# Builds MeetingCapture.app into macos/MeetingCapture/build/ (ad-hoc signed, runs only on this Mac).
set -eu
cd "$(dirname "$0")"
swift build -c release
# Quit a running copy so the next meeting opens the new build.
pkill -x MeetingCapture 2>/dev/null && sleep 1 || true
APP=build/MeetingCapture.app
rm -rf "$APP"
mkdir -p "$APP/Contents/MacOS" "$APP/Contents/Resources"
cp "$(swift build -c release --show-bin-path)/MeetingCapture" "$APP/Contents/MacOS/MeetingCapture"
cp Support/Info.plist "$APP/Contents/Info.plist"
# macOS ties the Microphone and System Audio permissions to the signature. Signing with a
# certificate (e.g. "Apple Development: …") keeps them across rebuilds; an ad-hoc signature
# changes with every build, so macOS treats each build as a new app and the old permission
# no longer applies (the app then hears pure silence). Override with SIGN_IDENTITY.
IDENTITY="${SIGN_IDENTITY:-$(security find-identity -v -p codesigning 2>/dev/null | sed -n 's/.*"\(Apple Development: [^"]*\)".*/\1/p' | head -n 1)}"
if [ -n "$IDENTITY" ]; then
  codesign --force --sign "$IDENTITY" --identifier local.meeting-translator.capture "$APP"
  echo "Signed with $IDENTITY"
else
  codesign --force --sign - --identifier local.meeting-translator.capture "$APP"
  echo "Ad-hoc signed: after each rebuild, macOS may need Microphone / System Audio access again."
  echo "If the app hears nothing: tccutil reset Microphone local.meeting-translator.capture; tccutil reset AudioCapture local.meeting-translator.capture"
fi
echo "Built $(pwd)/$APP"
