# Going back after a bad release

For the person who releases to production. A release does this, in one run of **Deploy to Production**: build the apps, make a backup if there are migrations, run the migrations, merge `main` into `production`. Going back is the same in reverse, and usually only the first half is needed.

## Which way

| What you see | Do this |
|---|---|
| The run went red before its step **Push Migrations** | Nothing changed. Fix it on `main` |
| The run went red in **Push Migrations** | The old apps still run, on a database that has the migrations before the one that failed. Check that the site works. The failed one would fail again, so skip it and add one that does it right: step 6 of [Bring back the database](#bring-back-the-database) |
| The run went red in the merge after it | The database is ready. Run the job again, or merge by hand: [Refused at the merge](#the-app-that-does-the-merge) says which pull request |
| The new apps are broken, the data is fine | [Bring back the old apps](#bring-back-the-old-apps) |
| A migration broke something, but the data is still there | Old apps first if that helps, then a new migration that repairs it ([database hotfixes](../.claude/rules/architecture/database.md)) |
| A migration destroyed data | [Bring back the database](#bring-back-the-database) |

**Who decides:** anyone who may merge into `production` can bring back the apps, right away. Only the owner of StreamWizard decides to bring back the database, because everything saved since the backup is lost.

Old apps can run on the new database when the migrations only added things. Read the list of migrations in the run first: if one drops or renames something the old apps use, bringing back only the apps doesn't help.

## Bring back the old apps

1. Open the last merged pull request named **Deploy: main → production** and press **Revert**. That opens a pull request into `production`.
2. Is `/home/bun/.doppler/fallback` not in the Dockerfiles of that old version? Then first remove the [volume with settings](./dokploy-deploy.md#starting-while-doppler-doesnt-answer) from each app in Dokploy, or the old version doesn't start. Does that version not have `infra/docker/service.Dockerfile`, and does Dokploy build from it? Then set [**Docker File** back](./dokploy-deploy.md#changing-over-to-the-two-shared-dockerfiles) first, or it doesn't build. Does an app get its [image from GitHub](./dokploy-deploy.md#changing-over-on-production), and is `production` not in the `branches` of `.github/workflows/app-images.yml` in that old version? Then nothing deploys that app after the merge: let [Dokploy build it again](./dokploy-deploy.md#changing-over-on-production) first.
3. Merge it with a merge commit. The old version is deployed as with any release. For an app with an image from GitHub that is quick, because the image from before is still there. Dokploy builds the others.
4. The workflow **Check Deploy** turns green when the apps it can reach run that commit, or an older one with the same files. Then look at the site, the admin app and one overlay yourself.

`production` now differs from `main` on purpose. The next release stops before it changes anything until `main` knows about it:

```bash
git fetch origin
git checkout -b release/again origin/main
git merge origin/production          # takes the rollback along: the bad release is gone here too
git revert <the commit that says "Revert ...">   # and back again, now on purpose
# fix what was wrong, commit
```

Open a pull request from this branch to `main` and merge it with a merge commit. That is a normal release again.

Keep the `git revert`, also when part of the release should stay away. Without it `main` misses the migrations production already ran, and the next release from `staging` leaves out everything that was rolled back. Take the bad part out in its own commit after it, and do the same on `staging`.

## Bring back the database

You need Docker, a checkout of `main`, production's database URL (`SUPABASE_DB_URL` in Infisical: environment `prod`, folder `/github`) and the backup passphrase.

If the Supabase project has point-in-time recovery, use that instead: **Database → Backups** in the Supabase dashboard, a moment just before the step **Push Migrations to Production Supabase** started. It puts back everything, sign-in included. The steps below work without it.

1. **Stop the apps** in Dokploy, so nobody saves something that is about to disappear.
2. **Get the backup.** The summary of the release run names the file (`before-release/streamwizard-….dump.gpg`). Download it from the backup bucket.
3. **Try it.** This does everything and then takes it back. Nothing changes:

   ```bash
   read -rs DATABASE_URL && read -rs BACKUP_PASSPHRASE && export DATABASE_URL BACKUP_PASSPHRASE
   infra/supabase-backup/release/restore.sh streamwizard-….dump.gpg
   ```

   It prints how many accounts come back and the newest migration.
4. **Do it:** the same command with `--apply` after the file name. It first saves the database as it is now, in the folder you are in, and then restores in one go: completely, or not at all.
5. **[Bring back the old apps](#bring-back-the-old-apps)**, start them again, and check that you can sign in, open the dashboard and see an overlay.
6. **Before the next release,** deal with the migration that went wrong. Production no longer knows it ran, so the next release would run it again. Tell production to skip it:

   ```bash
   supabase migration repair --db-url "$DATABASE_URL" --status applied <its number>
   ```

   Then add a new migration that does it right. Staging has the bad one, production doesn't, so the new one has to work on both.
7. Delete the files with data from your computer.

What the restore brings back: all our own tables, functions and rights, the migration history, and the scheduled jobs. Not in it:

- **Sign-in data** stays as it is now. An account made after the backup is removed, because its data is gone, and that person can sign up again. An account that was deleted after the backup stays deleted.
- **Files** (clips, overlay images, recordings) aren't in the database. A file that was deleted since then is still gone.

## The app that does the merge

`production` only changes through a pull request, and the release merges it without a review. A **GitHub App** of the organization does that, so a release doesn't stop when one person leaves or their token ends. For each release the app gets a token that works for an hour.

Setting it up, once, by an owner of the organization:

1. On GitHub: the organization's **Settings → Developer settings → GitHub Apps → New GitHub App**. Turn the webhook off. Under **Repository permissions**, set **Contents**, **Pull requests** and **Workflows** to read and write, and nothing else. Only this account may install it.
2. **Install App**: the organization, and only this repository.
3. **Generate a private key**. GitHub downloads a `.pem` file.
4. In Infisical, environment `prod`, folder `/github`: `RELEASE_APP_CLIENT_ID` (the Client ID on the app's page) and `RELEASE_APP_PRIVATE_KEY` (all of the `.pem` file, with its first and last line). Infisical puts them in the GitHub environment `production`. Then delete the file.
5. In the repository: **Settings → Rules → Rulesets**, the one for `production`: add the app to the **Bypass list**, for pull requests only.

**A new key:** make one on the app's page, put it in Infisical, and delete the old one on that page. A run without a key that works stops at its first step, before anything changes.

**Refused at the merge?** Then the migrations are done. Run the job again, or merge the pull request into `production` by hand with a merge commit. Take the one from `main` of this repository: its page says **from `main`**, without a name in front, and its last commit is the one the run names in its error. Then look at step 5.

## The backup before each release

With migrations waiting, the run makes a backup of the whole database, encrypts it, stores it in a private bucket and checks that it arrived. Without a finished backup there is no migration. It is separate from the nightly backup (`infra/supabase-backup`).

It needs these secrets in the GitHub environment `production`. Infisical puts them there, from the folder `/github` of `prod`:

| Secret | What it is |
|---|---|
| `BACKUP_S3_ENDPOINT` | The `https://` address of the S3-compatible storage |
| `BACKUP_S3_BUCKET` | A private bucket for these backups only, at a company our privacy policy names |
| `BACKUP_S3_REGION` | Only if the storage asks for one |
| `BACKUP_S3_ACCESS_KEY_ID`, `BACKUP_S3_SECRET_ACCESS_KEY` | A key for that bucket only |
| `BACKUP_PASSPHRASE` | Encrypts the files. Keep it in the password manager too: without it a backup is worthless |

The backup and the restore only connect when the database's certificate is signed by Supabase (`infra/supabase-backup/supabase-ca.crt`) and carries the name in the database URL. If a run stops with `certificate verify failed`, [the backup's README](../infra/supabase-backup/README.md#certificate-check) says what to do.

The bucket is in Cloudflare R2, in the EU. It deletes files after 14 days. We promise people that their data leaves our backups within 3 months.

**Without them, or when the storage is down:** make a backup yourself, start **Deploy to Production** by hand on `main`, and tick "I made a backup of the production database myself, just now".

## Practice

`infra/supabase-backup/release/drill.test.sh` walks through the database half on a local test database: back up, run a bad migration, restore, compare. CI does that for every pull request that touches the database, and runs all database tests on the result.
