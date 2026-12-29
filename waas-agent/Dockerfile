# Build from the repository root (the module replaces ../shared):
#   docker build -f waas-agent/Dockerfile .
FROM --platform=$BUILDPLATFORM golang:1.27.5@sha256:3e9fdd830830e9c6005d172aefd8a14aa1fd193c9975c6cb244b7810173f6d1a AS builder
ARG TARGETOS TARGETARCH
WORKDIR /src
COPY shared/go.mod shared/go.sum shared/
COPY waas-agent/go.mod waas-agent/go.sum waas-agent/
WORKDIR /src/waas-agent
RUN go mod download
COPY shared/ /src/shared/
COPY waas-agent/ ./
RUN CGO_ENABLED=0 GOOS=$TARGETOS GOARCH=$TARGETARCH go build -trimpath -o /out/waas-agent ./cmd

# PulseAudio for the audio routes (ADR 0004): the daemon, the three
# modules the sidecar loads and parec, with the shared libraries they
# resolve — copied into the same base below instead of installing the
# package there, because Debian's pulseaudio drags gstreamer, ffmpeg and
# the ALSA plugins (≈190 MB) that nothing here loads. Alpine's build is
# not an option: its module-pipe-source aborts on every FIFO read
# (pa_frame_aligned assertion, pulseaudio 17.0-r5 on 3.23).
# One upgraded layer shared by pulse and the runtime: Debian security
# fixes the digest does not carry yet, and the libraries copied from pulse
# (libc among them) always match the runtime's own.
FROM debian:13-slim@sha256:faa19aad47c2bab02ff384beff2e98af8a452d6a089015a639b502e123d48979 AS base
RUN apt-get update \
 && apt-get upgrade -y \
 && rm -rf /var/lib/apt/lists/*

FROM base AS pulse
# Unpinned on purpose: the stage is a throwaway source of binaries and
# Debian's point releases retire the old version, which a pin would turn
# into a build failure at every base digest bump.
# hadolint ignore=DL3008
RUN apt-get update \
 && apt-get install -y --no-install-recommends pulseaudio pulseaudio-utils \
 && rm -rf /var/lib/apt/lists/*
# Debian is merged-usr (/lib -> usr/lib): resolve each directory to its
# real path so COPY below never writes through the symlink.
RUN set -eu; \
    take() { d=$(readlink -f "$(dirname "$1")"); mkdir -p "/out$d"; cp -L "$1" "/out$d/"; echo "$1" >> /tmp/taken.txt; }; \
    for d in /usr/lib/pulse-*/modules; do mods="$d"; done; \
    for f in /usr/bin/pulseaudio /usr/bin/parec \
             "$mods/module-native-protocol-unix.so" "$mods/libprotocol-native.so" \
             "$mods/module-null-sink.so" "$mods/module-pipe-source.so"; do \
        take "$f"; \
        ldd "$f" > /tmp/ldd.txt; \
        awk '$2 == "=>" && $3 ~ /^\// { print $3 }' /tmp/ldd.txt > /tmp/libs.txt; \
        while read -r lib; do take "$lib"; done < /tmp/libs.txt; \
    done

# The copied binaries are (L)GPL: redistributing them needs their licence
# text and a pointer to the source (GPL-2.0 s.1 and s.3). Resolve each
# copied file to its owning package (dpkg only knows the real /usr/lib
# path, not the merged-usr /lib symlink), then ship that package's
# copyright file, a manifest (binary package=version plus its source
# package and version) and a NOTICE.
RUN set -eu; \
    doc=/out/usr/share/doc/waas-agent; mkdir -p "$doc"; \
    sort -u /tmp/taken.txt > /tmp/files.txt; \
    while read -r f; do dpkg -S "$(readlink -f "$f")"; done < /tmp/files.txt > /tmp/owners.txt; \
    sed -e 's/: .*//' -e 's/, /\n/g' /tmp/owners.txt > /tmp/owners-pkgs.txt; \
    sort -u /tmp/owners-pkgs.txt > /tmp/pkgs.txt; \
    while read -r pkg; do \
        name=${pkg%%:*}; mkdir -p "/out/usr/share/doc/$name"; \
        cp -L "/usr/share/doc/$name/copyright" "/out/usr/share/doc/$name/"; \
        dpkg-query -W -f '${Package}=${Version} (source: ${source:Package} ${source:Version})\n' "$name" >> "$doc/packages.txt"; \
    done < /tmp/pkgs.txt; \
    sort -u -o "$doc/packages.txt" "$doc/packages.txt"; \
    printf '%s\n' \
      'The PulseAudio binaries and shared libraries in this image are unmodified' \
      'Debian packages, listed in packages.txt as package=version (source: source' \
      'package and version). Their licences are in' \
      '/usr/share/doc/<package>/copyright. The corresponding source of those exact' \
      'versions is at https://snapshot.debian.org/ (or: apt-get source' \
      '<source package>=<source version>).' > "$doc/NOTICE"

# The operator sets runAsUser/runAsGroup to the desktop's uid/gid
# (kasmweb: 1000) so uploads land owned by the session user and the
# PulseAudio socket is reachable from the desktop.
FROM base
WORKDIR /
COPY --from=pulse /out /
COPY --from=builder /out/waas-agent /waas-agent
USER 65532:65532
ENTRYPOINT ["/waas-agent"]
