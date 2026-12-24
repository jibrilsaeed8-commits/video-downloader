# Linux test machine: Ubuntu 24.04 set up by setup-ubuntu.sh, the same script a
# plain Ubuntu or WSL uses. Built by run-docker.cjs from the repository root.
FROM ubuntu:24.04

COPY package.json /setup/package.json
COPY test/linux/setup-ubuntu.sh /setup/test/linux/setup-ubuntu.sh
RUN bash /setup/test/linux/setup-ubuntu.sh && rm -rf /var/lib/apt/lists/*

WORKDIR /ext
