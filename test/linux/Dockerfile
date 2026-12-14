# Linux test machine: Ubuntu 24.04 with Node and Playwright's Chromium (the
# official Playwright image, same version as playwright-core in package.json),
# plus ffmpeg for the fixture and Firefox from Mozilla's own apt repository
# (Ubuntu's firefox package is only a Snap stub, which a container can't run).
FROM mcr.microsoft.com/playwright:v1.66.0-noble

RUN apt-get update \
 && apt-get install -y --no-install-recommends ffmpeg ca-certificates wget \
 && install -d -m 0755 /etc/apt/keyrings \
 && wget -qO /etc/apt/keyrings/packages.mozilla.org.asc https://packages.mozilla.org/apt/repo-signing-key.gpg \
 && echo "deb [signed-by=/etc/apt/keyrings/packages.mozilla.org.asc] https://packages.mozilla.org/apt mozilla main" \
      > /etc/apt/sources.list.d/mozilla.list \
 && printf 'Package: *\nPin: origin packages.mozilla.org\nPin-Priority: 1000\n' > /etc/apt/preferences.d/mozilla \
 && apt-get update \
 && apt-get install -y --no-install-recommends firefox \
 && rm -rf /var/lib/apt/lists/*

WORKDIR /ext
