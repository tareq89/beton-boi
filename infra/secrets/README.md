# Secrets (sops + age)

Every secret lives here **encrypted**. Only the operator's, the recovery and the host age keys can open it.
Plaintext never gets committed (CI guard: `scripts/check-tracked-files.mjs`).

```mermaid
flowchart LR
  A[operator laptop<br/>age private key] -->|sops edit| B[infra/secrets/*.enc.env<br/>in git, encrypted]
  B -->|sops -d with the host key, on the VM| C[write-env.yml]
  C -->|copy, 0640 root:deploy| D["/opt/biddaloy/<env>/.env on the VPS"]
  R[recovery key<br/>offline, Epic 65] -.can also decrypt.-> B
```

| File (`infra/secrets/`) | Stack | Who reads it | On the host (W3.01 writes it, `0640 root:deploy`) |
| --- | --- | --- | --- |
| `prod.enc.env` | prod | `deploy/compose.stack.yml` (`ENV_NAME=prod`), `config:check --env prod`, the smoke test | `/opt/biddaloy/prod/.env` |
| `staging.enc.env` | staging | `deploy/compose.stack.yml` (`ENV_NAME=staging`), the nightly refresh | `/opt/biddaloy/staging/.env` |
| `demo.enc.env` | demo | `deploy/compose.stack.yml` (`ENV_NAME=demo`), `scripts/demo/reset.sh` | `/opt/biddaloy/demo/.env` |
| `edge.enc.env` | edge | `deploy/compose.edge.yml`, `deploy/compose.edge-direct.yml`, deploy messages | `/opt/biddaloy/edge/.env` |
| `ops.enc.env` | ops | `deploy/compose.ops.yml` (Beszel, Kuma, Dozzle) | `/opt/biddaloy/ops/.env` |
| `*.example.env` | all | people | nowhere: committed key lists with empty values |

Staging has no OAuth or SMS keys on purpose (D6); its Turnstile pair is Cloudflare's public
always-pass test pair. The examples hold a value only for public defaults (stack name, memory
limits, that test pair): the list is in `scripts/check-tracked-files.mjs`.

Paths and switches the deploy sets itself are not in any example (`EDGE_DIR`, `REPO_DIR`,
`OPS_DIR`, `PG_TLS_DIR`, `EDGE_TRUSTED_CIDR`, `BACKUP_AGE_KEY_DIR`).

`BESZEL_KEY` is in both `edge.example.env` (the agent in `compose.edge.yml`) and `ops.example.env`
(the hub); it is the same public value.

### Filling `edge.enc.env` and `ops.enc.env` (tunnel mode)

Open each file with `sops infra/secrets/edge.enc.env` (an editor opens on the decrypted text; saving
re-encrypts it). Fill only what your setup uses:

| Key | File | What to put | Example | Needed? |
| --- | --- | --- | --- | --- |
| `BESZEL_KEY` | `edge` **and** `ops` (same value) | Public key from the Beszel hub: **Add system → "Public Key" → copy** | `ssh-ed25519 AAAAC3Nz...` | Yes. Empty means the `beszel-agent` container restarts in a loop |
| `ROOT_DOMAIN` | `edge` | The apex your school sites hang under, same as `LANDING_DOMAIN`. `biddaloy-doctor` checks school sites against it | `schoolmanagerp.com` | Yes |
| `STAGING_SITE_HOSTS` | `edge` | Staging school-site hostnames, space separated, lower-case, **no quotes** | `model-school-staging.schoolmanagerp.com` | Only if a staging school site exists. Otherwise **leave the key out** (sops keeps an empty value as plain text and CI refuses it, #4013) |
| `LETSENCRYPT_EMAIL` | `edge` | Contact address for Let's Encrypt | `ops@school.example` | **No.** Direct mode only; yours is `EDGE_MODE=tunnel` |
| `BASIC_AUTH_HTPASSWD` | `edge` | Backup login for staging/ops hosts: `htpasswd -nB <user>` | `admin:$2y$05$...` | **No** if Cloudflare Access protects staging/ops (`CF_ACCESS_AUD_*`) |
| `LANDING_VERSION` | `edge` | Nothing. The deploy fills it in | | No |

Random passwords and secrets: `openssl rand -hex 32` (hex only, see step 4 above).

```mermaid
flowchart LR
  A["Beszel hub<br/>Add system"] -->|copy Public Key| B["sops ops.enc.env<br/>BESZEL_KEY=..."]
  A -->|same value| C["sops edge.enc.env<br/>BESZEL_KEY=..."]
  B --> D["commit + push"]
  C --> D
  D --> E["biddaloy-deploy ops sha<br/>biddaloy-deploy edge sha"]
  E --> F["beszel-agent connects,<br/>crash loop ends"]
```

Worked example. You copied the key from Beszel, and you have no staging school site yet:

```bash
sops infra/secrets/ops.enc.env     # add:  BESZEL_KEY=ssh-ed25519 AAAAC3Nz...
sops infra/secrets/edge.enc.env    # add:  BESZEL_KEY=ssh-ed25519 AAAAC3Nz...  (identical)
                                   #       ROOT_DOMAIN=schoolmanagerp.com
                                   #       (no STAGING_SITE_HOSTS line at all)
git add infra/secrets && git commit -m "secrets: Beszel key, root domain" && git push
# then deploy ops and edge at that new commit (biddaloy-deploy), see docs/architecture/12-operations.md
```

Later, when `model-school-staging` exists, add `STAGING_SITE_HOSTS=model-school-staging.schoolmanagerp.com`
to `edge.enc.env`, and add that host to the Cloudflare Access `Staging` app
([25-cloudflare.md](../../docs/architecture/25-cloudflare.md)).

### Check a file before it ships

```bash
sops -d infra/secrets/staging.enc.env | yarn config:check --env staging --file /dev/stdin
# from the app image, nothing else needed:
#   node server/dist/scripts/config-check.js --env <prod|staging|demo> --file /dev/stdin
```

It fails on a missing required variable, a wrong `ENV_NAME`, a lone Turnstile key, and on a
staging or demo file that points at the prod database or bucket. Errors name variables, never
values.

## One-time setup

Install `sops` (3.9 or newer, for `--filename-override`) and `age` (`brew install sops age`).

1. **Operator key** (on your laptop):
   ```bash
   mkdir -p ~/.config/sops/age
   age-keygen -o ~/.config/sops/age/keys.txt   # prints "Public key: age1..."
   export SOPS_AGE_KEY_FILE=~/.config/sops/age/keys.txt
   ```
2. **Recovery key**: run `age-keygen` once on a *different* machine. Store the
   private half as Epic 65 (#1737) says. Never on a laptop that also holds the
   operator key.
3. Put the three **public** keys (`age1...`: operator, recovery, host) into
   `.sops.yaml`, replacing the `REPLACE_WITH_...` placeholders. Make the host
   key on the VPS (`age-keygen`) and copy only its public half. Commit that. If a
   file already exists, run `sops updatekeys infra/secrets/<file>` for each.
4. Create each file with the sops editor, so no plaintext copy touches disk:
   ```bash
   sops infra/secrets/prod.enc.env     # opens $EDITOR on a new file; paste the keys from prod.example.env and fill values
   ```
   Make each random value with `openssl rand -hex 32`. Hex only: compose
   expands `$` in unquoted `.env` values, and `POSTGRES_PASSWORD` goes into
   `DATABASE_URL` without URL-encoding, so `@`, `/`, `:` and `$` break it.
   Never fill the values into `prod.example.env` itself: the CI guard fails on
   any value there.
   Repeat for `demo`, `staging`, `edge` and `ops`. No certificate file is kept here:
   tunnel mode needs none at the origin, and direct mode gets Let's Encrypt on the VM.
5. Check **both** keys work. Run the recovery check on a clean machine, or with
   an empty home so nothing is cached, then lock that key away:
   ```bash
   sops -d infra/secrets/prod.enc.env >/dev/null && echo laptop ok
   HOME=$(mktemp -d) SOPS_AGE_KEY_FILE=/Volumes/usb/recovery.txt sops -d infra/secrets/prod.enc.env >/dev/null && echo recovery ok
   ```

CI guard: `scripts/check-tracked-files.mjs` checks content, not just names.

| Tracked file | Must be |
| --- | --- |
| `infra/secrets/*.enc.env` | sops output: every value line is `KEY=ENC[AES256_GCM,...`, every comment is `#ENC[AES256_GCM,...`, and only the `sops_*` metadata keys sops writes (version, mac, lastmodified, unencrypted_suffix, age recipients). One plaintext line or comment added in a normal editor fails it. |
| `infra/secrets/*.enc.pem` | sops JSON: `data` starts with `ENC[`, and a `sops` block. |
| any `*.example.env` | every `KEY=` empty, and no commented-out `# KEY=value`. Only the public defaults listed in `check-tracked-files.mjs` are allowed (stack name, memory limits, the Turnstile test pair). The same script also fails when a `${VAR}` in `deploy/*.yml` is not a key of its stack's example file. |
| any other `*.env`, `*.env.bak` / `.txt` / `~`, `*.dotenv`, `.envrc` | not tracked at all (a decrypted `sops -d ... > prod.env` copy). `*.example.env` is fine. |
| `infra/ansible/.vault*` | not tracked at all. |
| anything | no age private key, no PEM private key, and no line like `POSTGRES_PASSWORD=<12+ chars>` for the main secret keys unless it is `ENC[...]` or a test value. |

## Everyday

| Do                    | Command                                                |
| --------------------- | ------------------------------------------------------ |
| Edit                  | `sops infra/secrets/prod.enc.env`                      |
| View                  | `sops -d infra/secrets/prod.enc.env`                   |
| Change recipients     | edit `.sops.yaml`, then `sops updatekeys infra/secrets/<file>` for each file |
| Push to the server    | commit the changed file, push to main, then a full `deploy.yml` of that NEW commit (the playbooks read secrets from the checkout; rotation steps: `docs/architecture/12-operations.md` section 8). `--tags env` only rewrites `.env` and restarts nothing |

**Add a new key:**

1. Use it in the compose file as `${NAME}` (or `${NAME:-default}`).
2. Add `NAME=` with a one-line comment (what, where to get it, example shape) to the matching
   `*.example.env`. `node scripts/check-tracked-files.mjs` fails until you do.
3. `sops infra/secrets/<stack>.enc.env`, add the value, commit, deploy.

**Rotate a key:** edit the value with `sops`, commit, run a full `deploy.yml`. For `JWT_SECRET` and
`SETTINGS_ENCRYPTION_KEY`, move the old value to `*_PREVIOUS` first so nobody is signed out; the
steps per secret are in `docs/architecture/12-operations.md` section 8.

## Laptop lost

1. Decrypt with the recovery key (step 5 above, on a clean machine).
2. Make a new operator key, update `.sops.yaml`, run `sops updatekeys` on every file.
3. Assume the old key is stolen: **rotate every secret** (section 8 of
   `12-operations.md`), then commit the re-encrypted files.
