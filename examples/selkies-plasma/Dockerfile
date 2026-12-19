# Build the pinned Plasma base in test/selkies/plasma26 first. For a shared
# environment use its published OCI digest as PLASMA_IMAGE.
ARG PLASMA_IMAGE=waas-plasma:selkies-2.3.1
FROM ${PLASMA_IMAGE}
USER root
RUN apt-get update && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends \
    mousepad && rm -rf /var/lib/apt/lists/* \
    && find / -xdev -type f -perm /6000 -exec chmod a-s {} +
# Preserve the managed desktop's UID, permissions and launcher contract.
USER 1000:1000
