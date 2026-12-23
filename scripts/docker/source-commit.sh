#!/bin/sh
# Prints the commit of the checkout in the current folder, or "unknown" when
# there is no git data. The app Dockerfiles run it in their `source` stage, on
# the two files .dockerignore lets through; the base image has no git.
head="$(cat .git/HEAD 2>/dev/null)"
case "$head" in
  "ref: "*) head="$(cat ".git/${head#ref: }" 2>/dev/null)" ;;
esac
echo "${head:-unknown}"
