# The one Telegraf on the Dokploy host: host and container metrics, plus the
# Supabase platform scrape. See README.md.
#
# Secrets come from Doppler at runtime: set DOPPLER_TOKEN to a service token
# for the streamwizard project's prd config.
#
# Config and scripts are baked in instead of bind-mounted: a missing
# bind-mount source makes Docker create an empty root-owned directory in its
# place.
FROM telegraf:1.40-alpine

# Install Doppler CLI via official package repo
RUN wget -q -t3 'https://packages.doppler.com/public/cli/rsa.8004D9FF50437357.key' \
      -O /etc/apk/keys/cli@doppler-8004D9FF50437357.rsa.pub && \
    echo 'https://packages.doppler.com/public/cli/alpine/any-version/main' >> /etc/apk/repositories && \
    apk add --no-cache doppler

COPY telegraf.conf /etc/telegraf/telegraf.conf
COPY apps.star /etc/telegraf/apps.star
COPY --chmod=0755 scrape-supabase.sh /etc/telegraf/scrape-supabase.sh

# The container runs as the telegraf user; give the Doppler CLI a writable
# place for its config.
ENV DOPPLER_CONFIG_DIR=/tmp/.doppler

# doppler run injects the secrets, then hands off to the stock telegraf
# entrypoint.
ENTRYPOINT ["doppler", "run", "--", "/entrypoint.sh"]
CMD ["telegraf"]
