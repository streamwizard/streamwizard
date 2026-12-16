# Telegraf shipping Supabase platform metrics into InfluxDB, one environment
# per deployment.
#
# Config and scrape script are baked into the image instead of bind-mounted:
# Dokploy (and plain `docker compose`) creates an empty root-owned directory
# when a bind-mount source is missing, which silently breaks the config.
#
# Secrets come from Doppler at runtime: set DOPPLER_TOKEN to a service token
# for the streamwizard project's prd or stg config — see README.md.
FROM telegraf:1.31-alpine

# Install Doppler CLI via official package repo
RUN wget -q -t3 'https://packages.doppler.com/public/cli/rsa.8004D9FF50437357.key' \
      -O /etc/apk/keys/cli@doppler-8004D9FF50437357.rsa.pub && \
    echo 'https://packages.doppler.com/public/cli/alpine/any-version/main' >> /etc/apk/repositories && \
    apk add --no-cache doppler

COPY telegraf.conf /etc/telegraf/telegraf.conf
COPY --chmod=0755 scrape-supabase.sh /etc/telegraf/scrape-supabase.sh

# doppler run injects the secrets, then hands off to the stock telegraf
# entrypoint (which drops privileges to the telegraf user).
ENTRYPOINT ["doppler", "run", "--", "/entrypoint.sh"]
CMD ["telegraf"]
