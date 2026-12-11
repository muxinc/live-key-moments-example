#!/bin/sh
# Push a test source to an RTMP URL for SECONDS (default 120), then stop.
#   scripts/test-source.sh rtmp://localhost:1936/live/test-relay
#   scripts/test-source.sh rtmp://localhost:1935/live/gsw-lal 600 ~/Movies/game.mp4 4140
# With a FILE it starts START seconds in (default 0) and stops at the file's
# end if that comes first. It doesn't loop: with -ss, a loop jumps the
# timestamps by the file's length, -re then sleeps that long, and ffmpeg
# hangs connected instead of exiting.
# Every source goes out at 720p, the resolution the plan's cost assumes.
# With no FILE it pushes ffmpeg's test pattern with a quiet tone and a loud
# 2 s burst every 30 s, so a loudness trigger fires. Either way the video
# carries the burned-in label "push HH:MM:SS.mmm", the pusher's PTS, which the
# clock checks read back from Mux thumbnails and the app's screen.
set -eu
[ $# -ge 1 ] || { echo "usage: scripts/test-source.sh RTMP_URL [SECONDS] [FILE [START]]" >&2; exit 2; }
url=$1
seconds=${2:-120}
file=${3:-}
start=${4:-0}
label="drawtext=fontfile=/System/Library/Fonts/Supplemental/Arial.ttf:fontsize=36:fontcolor=white:box=1:boxcolor=black@0.6:x=20:y=48:text='push %{pts\:hms}'"
if [ -n "$file" ]; then
  set -- -re -ss "$start" -i "$file"
else
  set -- -re -f lavfi -i testsrc2=size=1280x720:rate=30 \
    -re -f lavfi -i "aevalsrc=0.05*sin(2*PI*440*t)+if(lt(mod(t\,30)\,2)\,0.8*sin(2*PI*880*t)\,0):s=48000:c=stereo"
fi
exec ffmpeg -hide_banner -loglevel warning "$@" -t "$seconds" \
  -vf "scale=-2:720,$label" -c:v libx264 -preset veryfast -tune zerolatency -pix_fmt yuv420p \
  -b:v 2500k -g 60 -keyint_min 60 -sc_threshold 0 \
  -c:a aac -b:a 128k -ar 48000 -ac 2 \
  -f flv "$url"
