FROM nginx:stable-alpine@sha256:8eb04fe3b385090e9aa02961f77398ad09b6bf33ab07f6669a5bb7acce22c0d3
COPY --chown=101:101 . /srv/bundled/
USER 101:101
RUN test -s /srv/bundled/index.html && test -s /srv/bundled/app.js
