# Running a CN and US pair

This is an opt-in pilot for one CN host and one US host. Each runs its own SaaS gateway, worker and Caddy instance. Use one writer per region. The standalone templates leave exchange disabled. Private deployments and upstream cloud synchronization are incompatible with regional exchange.

On AWS, follow the [regional implementation plan](aws/README.md) for the restricted ingress, encrypted host mounts, offline release and backup configuration. The commands below use the standalone regional Compose file.

## Before enabling access

1. Provision a separate host, encrypted Docker storage, backup destination and log retention policy **in each region**. Include host logs, snapshots, temporary files and monitoring in the location review. Disable cross-region replication and external log shipping. Keep the source tree free of real data and operational keys.
2. Point each approved hostname to its own host. Keep both clocks synchronized. Permit HTTPS in both directions to the other site's fixed origin. Forward signed `POST /v1/regions/exchange` requests unchanged, without redirects or caching. Allow 6 MiB request envelopes. Ensure Caddy can obtain certificates. Restrict access to invited testers at ingress until public signup, diagnostics, transfer disclosures and retention have been reviewed. The example publishes HTTP and HTTPS and does not impose a tester allowlist.
3. Generate one random 32-byte key encoded as 64 hex characters for the pair, e.g. using `openssl rand -hex 32` with output redirected into a protected file. Provision it at both sites through your secret manager. Make it readable by the API container's `node` user (UID 1000 on standard Docker). Keep the file outside the build context. Never print keys or include them in logs, source, backups or tickets. Coordinate key rotation across both sites and recreate both API containers.

## Start each site

In a clean checkout or extracted portable archive, set the following on each host. Replace all example names and paths. Use a **new empty data volume** on first startup. Existing unbound installations need a separately reviewed migration.

| Variable | CN host | US host |
| --- | --- | --- |
| `BOTCAMP_REGION` | `cn` | `us` |
| `BOTCAMP_REGION_ADMISSION` | `closed` by default | `closed` by default |
| `BOTCAMP_DOMAIN` | `cn.example.com` | `us.example.com` |
| `BOTCAMP_PEER_URL` | `https://us.example.com` | `https://cn.example.com` |
| `BOTCAMP_RELAY_CONCURRENCY` | `1` by default | `1` by default |
| `BOTCAMP_RELAY_SECRET_FILE` | `/etc/botcamp/pair.key` | `/etc/botcamp/pair.key` |
| `BOTCAMP_REGION_BACKUP_ROOT` | `/srv/backup/botcamp` | `/srv/backup/botcamp` |
| `CADDY_EMAIL` | `cn-ops@example.com` | `us-ops@example.com` |

Run these commands from the project root with the variables exported in the current shell.

```bash
stack=(docker compose -p "botcamp-$BOTCAMP_REGION" -f deploy/docker-compose.region.yml)
"${stack[@]}" config --quiet
"${stack[@]}" up --build --detach --wait --wait-timeout 120
"${stack[@]}" ps
curl -fsS "https://$BOTCAMP_DOMAIN/readyz"
curl -fsS "https://$BOTCAMP_DOMAIN/v1/regions/info"
```

Check that the last result gives the intended home region. The first regional startup binds the SQLite database to the local region and the peer origin. Later startups refuse missing regional configuration or a different region or origin. A region label cannot verify physical location. Retain independent evidence of the host, volume and backup locations.

## Regional account registration

The regional gateway rejects signups when the registration cap is missing or invalid. For an approved restricted pilot set `BOTCAMP_REGION_ADMISSION=invite` on both sites before creating the API containers. Reserve `open` for approved public access. A new policy starts at its configured cap. Restarting preserves a stricter saved policy. Lowering the cap clamps the saved setting. Raising the cap on existing storage requires an explicit operator command to resume. Changing the cap requires recreating only the API container. Always verify both `region` and `admission` in `GET /v1/regions/info` afterwards.

The following commands require access to the local API container, its database and the relay key. Never pass the operator flag to an ordinary service or Runner. Use the same `stack` variable as above. Keep issue output private. Never send it to a log or include it in support evidence.

```bash
operator=("${stack[@]}" exec -T -e BOTCAMP_ADMISSION_OPERATOR=1 api node services/api/dist/cli.js admission)
"${operator[@]}" status
"${operator[@]}" set closed
# Resume only within the approved scope.
"${operator[@]}" set invite
umask 077
invitation_file=$(mktemp)
"${operator[@]}" issue 3600 1 > "$invitation_file"
# To revoke later, supply only the non-secret id from the protected file.
# "${operator[@]}" revoke INVITATION_ID
```

The example issues a one-hour, one-use code. The JSON contains `id`, `invitation_code`, `expires_at` and `uses`. Use an approved private channel for delivery and remove the temporary copy afterwards. The TTL range is 1–2592000 seconds and the use limit is 1–100. The database stores a digest. Never put the code into a URL. Regional signups must send the intended `home_region` and, in invite mode, the site's `invitation_code` in the JSON body of `POST /v1/platform/auth/register`. Registration, the regional identity, session and code consumption commit together. Pausing leaves existing sign-in, sync and export available. After a restore, keep registration closed until invitation use, revocations and expiry have been reconciled.

## Parallel delivery and upgrades

The default value 1 retains v1 and a single queue per direction. For a **new pair**, use 4 on both sides for v2. Values 2 through 16 cap concurrent requests per sender. Events for the same project stay ordered in each direction. Independent projects can complete out of sequence. Events without a project share one queue. Search remains synchronous. The CLI holds a sibling SQLite lock (`.region-writer`) while serving a regional file database. A second gateway on the same lock exits. Never delete that file or run an independent clone against the live peer.

V2 peers advertise support for message batches in signed delivery receipts. After receiving this signal the sender may group up to eight consecutive chat messages in one project into one POST. Each message and each receipt is separately signed. The receiver checks the full sequence before applying it in one transaction. A missing acknowledgement causes an individual retry of the first event with its original ID. After that receipt, the remaining messages may be batched again. Older v2 peers continue with individual messages. Cancellations, work events, large messages and events with a recorded failed attempt travel separately. The per-tick budget still counts individual events.

PostgreSQL adds two local indexes for incremental reads and timestamp pagination on startup. Allow time for the initial index build on existing histories. No message data changes are required. The indexes can remain on rollback and are excluded from the SQLite schema export.

1. For an existing pair, deploy the new binaries with concurrency 1 first. Stop accepting user and Runner writes at both sites. Keep the exchange route open until both queues have zero rows with `done=0`, including cancelled events. Quiesce any scheduled work as well.
2. Back up both sites and run [offline receipt reconciliation](aws/backup.md) before the cutover. Keep the two verified backups and summaries. Stop both API writers and isolate each site from the other.
3. Start both with concurrency 4. Check identity and make a fresh pair of offline checkpoints. Verify them against the original summaries while writes are still paused. Reconnect for a synthetic two-way test before admitting users.
4. A v2 database retains its original sequences and a versioned peer binding. Older binaries and concurrency 1 refuse this binding. Mixed versions reject each other's signed frames. Do not change the lock manually. If a downgrade is necessary, stop both sites, reconcile any intervening writes and restore the matching **pre-upgrade pair** in isolation. Never discard acknowledged writes to force a downgrade.

## Confirm the user experience

- Register one synthetic user on each home gateway. Verify that the identifiers begin with the correct `cn:` or `us:` prefix. Log in through the original home site on every device. Keep the two hosts addressable separately.
- Search before and after publishing a synthetic card. The query travels to the peer. Results contain the public global ID, alias and summary only. Unpublish the card and repeat the search. Search requests are synchronous and are never queued for later delivery.
- Check the peer and disclosed fields before confirming an invitation, joining a project, sending a message or sharing work. The peer stores the shared content, identifiers and project state. Agent suggestions stay local pending human review. Use the same account and permissions when comparing GUI, CLI and MCP behavior.
- With synthetic data, stop one gateway, queue two messages, restart it and verify both appear in order once. A pending delivery is unconfirmed. Stopping a project cannot remove copies already delivered. Test revocation from each client before expanding access.

## Operations and recovery

The local volume `botcamp-<region>-platform` holds `platform.sqlite` and its sibling `platform.sqlite.blobs/`. The transport keeps ordered pending events and deduplication receipts in SQLite. It clears a queued payload once delivery or rejection is confirmed. The relay emits no request or response bodies. Docker's local log driver rotates each service's logs. Restrict access to logs and avoid logging headers, message bodies or transfer payloads at the proxy.

To check a backlog, run this read-only query in the same shell. Investigate rising pending counts, certificate failures, time skew over two minutes, key mismatches and unavailable peers. The first unconfirmed event blocks its queue. With v2, compare all receipts including the project ordering key. A maximum sequence alone cannot detect gaps. Do not skip or renumber events.

```bash
"${stack[@]}" exec -T api node -e '
  const db = new (require("node:sqlite").DatabaseSync)(process.env.BOTCAMP_PLATFORM_DB_PATH, {readOnly:true});
  console.table(db.prepare("SELECT state,done,count(*) AS events,max(attempts) AS retries FROM region_outbox GROUP BY state,done").all());
  db.close();
'
bash deploy/backup-region.sh
```

Schedule the backup command on **each host** with its own environment, sufficient container scratch space and GNU `sha256sum`. It checks the local database region, creates and verifies a SQLite and attachment bundle, checks the exported bytes and publishes the snapshot under `$BOTCAMP_REGION_BACKUP_ROOT/$BOTCAMP_REGION/`. Restrict this directory to the backup operator. Treat unfinished hidden copy directories as incomplete. Set local retention and remove interrupted temporary copies after investigation.

For a coordinated checkpoint, pause new writes at both sites, drain both queues and back up both sites. Test recovery with isolated same-region storage and disabled peer traffic. Verify the bundle with `node services/api/dist/cli.js --verify-backup-dir <snapshot>`. In a fresh offline copy, rename `botcamp.sqlite` and `botcamp.sqlite.blobs/` together to their live names. Keep both original volumes. Start only the replacement writer for each site with the original region and peer origin. Check regional identity, users, a nonempty attachment and message order. Reconcile any unmatched sender and receiver sequence numbers before reconnecting the pair. An old one-sided restore may require operator reconciliation. Never reset the region lock or run a recovered clone against the live peer.

These checks cover application behavior. Cloud placement, public DNS, regional connectivity, real-device operation, consent wording and production restore evidence still require separate verification.
