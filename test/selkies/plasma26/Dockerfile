# Extract natively because GNU tar can use syscalls unavailable under emulation.
ARG UBUNTU_IMAGE=ubuntu:26.04@sha256:a8417def3fc37c2d8cf513fe69ef871d415a45a27847779fae461c5047710edd
FROM --platform=$BUILDPLATFORM ${UBUNTU_IMAGE} AS bundle
ARG TARGETARCH
RUN set -eux; \
    export DEBIAN_FRONTEND=noninteractive; \
    apt-get update; \
    apt-get install -y --no-install-recommends ca-certificates curl; \
    case "$TARGETARCH" in \
      arm64) arch=aarch64; sha=e5be93502429a7b59723fe266add079c8e66522c97fe702a3e39298075c5f914 ;; \
      amd64) arch=x86_64; sha=2b8d365558fbbe7fcabc5b40dc5b1be4a2a633c2111ae1e5e354d6daa7bc8cda ;; \
      *) exit 64 ;; \
    esac; \
    asset="selkies-2.3.1-$arch-linux-gnu.tar.gz"; \
    curl -fsSL --retry 3 --proto '=https' --proto-redir '=https' \
        "https://github.com/selkies-project/selkies/releases/download/2.3.1/$asset" -o "/tmp/$asset"; \
    printf '%s  %s\n' "$sha" "/tmp/$asset" | sha256sum --check --strict; \
    mkdir -p /opt/waas-selkies/bundle; \
    tar -xf "/tmp/$asset" --strip-components=1 --no-same-owner --no-same-permissions -C /opt/waas-selkies/bundle; \
    rm "/tmp/$asset"

FROM --platform=$BUILDPLATFORM ${UBUNTU_IMAGE} AS kwin-source
ARG KWIN_VERSION=4:6.6.7-0ubuntu0.1
RUN set -eux; \
    sed -i 's/^Types: deb$/Types: deb deb-src/' /etc/apt/sources.list.d/ubuntu.sources; \
    apt-get update; \
    DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends dpkg-dev; \
    mkdir -p /build; cd /build; apt-get source "kwin=$KWIN_VERSION"; \
    rm -rf /var/lib/apt/lists/*

FROM ${UBUNTU_IMAGE} AS kwin-build
ARG KWIN_VERSION=4:6.6.7-0ubuntu0.1
ARG KWIN_BUILD_JOBS=4
RUN set -eux; \
    sed -i 's/^Types: deb$/Types: deb deb-src/' /etc/apt/sources.list.d/ubuntu.sources; \
    apt-get update; \
    DEBIAN_FRONTEND=noninteractive apt-get build-dep -y --no-install-recommends "kwin=$KWIN_VERSION"; \
    DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends ninja-build patch; \
    rm -rf /var/lib/apt/lists/*
COPY --from=kwin-source /build/kwin-6.6.7 /build/kwin-6.6.7
WORKDIR /build/kwin-6.6.7
COPY kwin-follow-host-outputs.patch /tmp/kwin-follow-host-outputs.patch
RUN set -eux; \
    patch -p1 --fuzz=0 < /tmp/kwin-follow-host-outputs.patch; \
    cmake -S . -B /build/compiled -G Ninja \
      -DCMAKE_BUILD_TYPE=Release -DBUILD_TESTING=OFF \
      -DCMAKE_INSTALL_PREFIX=/usr \
      -DQTWAYLANDSCANNER_KDE_EXECUTABLE=/usr/lib/qt6/libexec/qtwaylandscanner; \
    cmake --build /build/compiled --target kwin_wayland --parallel "$KWIN_BUILD_JOBS"; \
    mkdir /kwin-artifacts; \
    cp /build/compiled/bin/kwin_wayland /kwin-artifacts/; \
    cp -L /build/compiled/bin/libkwin.so.6 /kwin-artifacts/libkwin.so.6; \
    strip --strip-unneeded /kwin-artifacts/kwin_wayland /kwin-artifacts/libkwin.so.6

FROM ${UBUNTU_IMAGE}
ARG KWIN_VERSION=4:6.6.7-0ubuntu0.1
RUN set -eux; \
    export DEBIAN_FRONTEND=noninteractive; \
    apt-get update; \
    apt-get install -y --no-install-recommends \
      ca-certificates curl dbus-daemon libcap2-bin epiphany-browser fonts-dejavu fonts-liberation \
      plasma-desktop plasma-workspace plasma-session-wayland "kwin-wayland=$KWIN_VERSION" "libkwin6=$KWIN_VERSION" \
      dolphin konsole kwrite gwenview ark systemsettings plasma-systemmonitor \
      breeze breeze-gtk-theme breeze-icon-theme kde-cli-tools kio-extras ksystemstats \
      xdg-desktop-portal-kde xdg-utils wayland-utils xwayland xkb-data \
      libgl1-mesa-dri libpulse0 libasound2t64 procps; \
    rm -rf /var/lib/apt/lists/*
COPY --from=bundle /opt/waas-selkies/bundle /opt/waas-selkies/bundle
COPY --from=kwin-build /kwin-artifacts/ /tmp/kwin-artifacts/
RUN set -eux; \
    kwin_lib="$(readlink -f "$(dpkg -L libkwin6 | grep '/libkwin.so.6$')")"; \
    install -m 0755 /tmp/kwin-artifacts/libkwin.so.6 "$kwin_lib"; \
    install -m 0755 /tmp/kwin-artifacts/kwin_wayland /usr/bin/kwin_wayland; \
    rm -rf /tmp/kwin-artifacts; \
    if getent passwd ubuntu >/dev/null; then test "$(id -u ubuntu)" = 1000; userdel -r ubuntu; fi; \
    if getent group 1000 >/dev/null; then test "$(getent group 1000 | cut -d: -f1)" = ubuntu; groupdel ubuntu; fi; \
    groupadd -g 1000 waas_user; \
    useradd -m -d /home/waas_user -u 1000 -g 1000 -s /bin/bash waas_user; \
    useradd -M -d /nonexistent -u 1001 -g 1000 -s /usr/sbin/nologin waas_streamer; \
    find / -xdev -type f -perm /6000 -exec chmod a-s {} +; \
    kwin="$(readlink -f "$(command -v kwin_wayland)")"; \
    if [ -n "$(getcap "$kwin")" ]; then setcap -r "$kwin"; fi; \
    test -z "$(getcap "$kwin")"; \
    command -v startplasma-wayland; command -v kwin_wayland; command -v plasmashell; command -v epiphany; command -v konsole; command -v dolphin
COPY config/ /etc/xdg/
COPY --chmod=0755 start-plasma.sh /usr/local/bin/waas-plasma-session
USER 1000:1000
WORKDIR /home/waas_user
ENV HOME=/home/waas_user
RUN /opt/waas-selkies/bundle/bin/selkies --version
EXPOSE 8080
# A normal WaaS launch replaces the entrypoint for each container.
ENTRYPOINT ["/usr/bin/false"]
