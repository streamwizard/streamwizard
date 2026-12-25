-- The local ingest server as a linked node, with the key of .secrets/ingest.env (up.sh).
insert into ingest_regions (id, label, active) values ('local', 'This computer', true)
on conflict (id) do update set active = true;

insert into ingest_nodes (name, status, ready_at, public_hostname, live_port, plugin_host, plugin_port, region_id)
values ('dev-stack', 'linked', now(), :'host', :port, :'plugin', 7001, 'local')
on conflict (name) do update set status = 'linked', maintenance = false, ready_at = coalesce(ingest_nodes.ready_at, now()),
  public_hostname = excluded.public_hostname, live_port = excluded.live_port,
  plugin_host = excluded.plugin_host, plugin_port = excluded.plugin_port, region_id = excluded.region_id;

delete from ingest_node_api_keys
where node_id = (select id from ingest_nodes where name = 'dev-stack') and key_hash <> :'hash';
insert into ingest_node_api_keys (node_id, key_hash)
select id, :'hash' from ingest_nodes n where name = 'dev-stack'
  and not exists (select 1 from ingest_node_api_keys k where k.node_id = n.id);
