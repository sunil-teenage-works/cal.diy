# Deploy the isolated Cal.diy development environment

This runbook provisions Next.js, NestJS API v2, PostgreSQL 18, and Redis on a dedicated Compute Engine VM. The preferred HTTPS origin is `dev.cal.teenage.works`. Use `dev.34-27-34-37.sslip.io` while the Cloudflare record is pending. The Docker backends bind to `127.0.0.1:13000` and `127.0.0.1:18080`. PostgreSQL and Redis use the project's internal network, separate named volumes, and no published ports.

GitHub Actions builds on a push to `dev`, smoke-tests both images, and publishes them to GHCR with the commit SHA as the tag and revision label. On the development VM, an optional systemd timer checks GitHub's exact `dev` ref and pulls its images as soon as both are published. The deploy script checks Compute Engine project, instance name, and an opt-in metadata value before using the local Docker context. It limits operations to the fixed Compose project, checks both image revision labels, runs migrations, and records the release after app health and connection checks pass.

## 1. Review and publish the development commit

The live remote query returned `main` at `ae027bb70e694e2d2c44569f398d6cbcee0389b1` and no `dev` ref at inspection time. Local `dev` was at that commit with unrelated local edits. Recheck before pushing. If a remote `dev` now exists, fetch and inspect divergence before integrating. A non-fast-forward push should stop for review.

The GitHub workflow defaults to `https://dev.34-27-34-37.sslip.io`. When the preferred DNS record is live, set the Actions repository variable `DEV_WEB_ORIGIN` to `https://dev.cal.teenage.works` without a trailing slash. Use the same origin in the VM environment and proxy. Confirm GitHub Packages allows this repository's workflow to publish the development packages. Check inherited workflows and any external production deploy hooks for their branch filters before the first push.

```bash
git status --short --branch
git branch --show-current                    # Expect dev
git ls-remote --heads origin refs/heads/dev refs/heads/main
git add -- .github/workflows/dev-images.yml deploy/dev DEV_SETUP.md
git diff --cached --stat
git diff --cached
git commit -m "feat(devops): isolate Cal.diy development deployment"
git push -u origin refs/heads/dev:refs/heads/dev  # Run only after authorizing the push
git rev-parse HEAD
```

If the index already has unrelated staged changes, review and coordinate before committing. Use the SHA only after the **Build Cal.diy development images** workflow completes. The workflow uses a disposable PostgreSQL 18 service on the GitHub runner for the web build and a second fresh Compose database for smoke tests. It applies migrations, checks migration status and Redis, and probes both applications before publishing. Keep Actions runner/build-only secrets separate from VM secrets. Treat the SHA tags as write-once in GHCR and restrict who can publish them.

## 2. Provision only the development VM

Run these commands from a GCP administrator shell after approval for a new installation. If `caldiy-dev` already exists, verify its configuration and continue to step 3. Use `us-central1-a` and the dedicated `10.43.0.0/24` subnet for this project. The earlier `10.42.0.0/24` example is already in use in `pandora-gpu`.

```bash
PROJECT=pandora-gpu
REGION=us-central1
ZONE=us-central1-a

gcloud projects describe "$PROJECT" --format='value(projectId)'
gcloud services enable compute.googleapis.com iap.googleapis.com --project="$PROJECT"

gcloud compute networks create caldiy-dev-vpc --project="$PROJECT" --subnet-mode=custom
gcloud compute networks subnets create caldiy-dev-subnet --project="$PROJECT" \
  --network=caldiy-dev-vpc --region="$REGION" --range=10.43.0.0/24
gcloud compute addresses create caldiy-dev-ip --project="$PROJECT" --region="$REGION"
DEV_IP=$(gcloud compute addresses describe caldiy-dev-ip --project="$PROJECT" \
  --region="$REGION" --format='value(address)')

gcloud compute firewall-rules create caldiy-dev-web --project="$PROJECT" \
  --network=caldiy-dev-vpc --direction=INGRESS --action=ALLOW --rules=tcp:80,tcp:443 \
  --source-ranges=0.0.0.0/0 --target-tags=caldiy-dev
gcloud compute firewall-rules create caldiy-dev-iap-ssh --project="$PROJECT" \
  --network=caldiy-dev-vpc --direction=INGRESS --action=ALLOW --rules=tcp:22 \
  --source-ranges=35.235.240.0/20 --target-tags=caldiy-dev

gcloud compute instances create caldiy-dev --project="$PROJECT" --zone="$ZONE" \
  --machine-type=e2-standard-4 --subnet=caldiy-dev-subnet --address="$DEV_IP" \
  --image-project=ubuntu-os-cloud --image-family=ubuntu-2404-lts-amd64 \
  --boot-disk-type=pd-balanced --boot-disk-size=80GB \
  --tags=caldiy-dev --metadata=caldiy-dev=enabled,enable-oslogin=TRUE \
  --no-service-account --no-scopes
```

Console equivalent: select the development project, create a custom VPC/subnet in **VPC network**, reserve a regional external IP in **IP addresses**, and add only the two targeted ingress rules. In **Compute Engine → VM instances**, create `caldiy-dev` on that network with Ubuntu 24.04 x86-64, the reserved IP, the `caldiy-dev` tag, OS Login and opt-in metadata, and no service account. Grant the authorized operator IAP tunnel access and the required Compute/OS Login permissions at the narrowest scope. Keep the development network unpeered from production and keep the development storage and backup destination separate. [Create a Linux VM](https://docs.cloud.google.com/compute/docs/create-linux-vm-instance) · [IAP TCP forwarding](https://docs.cloud.google.com/iap/docs/using-tcp-forwarding) · [Firewall rules](https://docs.cloud.google.com/firewall/docs/using-firewalls)

## 3. Install the revision's deployment files and secrets

For the provisioned development VM, direct SSH is allowed from the workstation's current public IPv4 through the `caldiy-dev-direct-ssh` firewall rule. Keep the rule limited to a single trusted `/32` and update that range if the workstation address changes. The VM accepts the existing Google Compute Engine operator public key through its instance metadata. OS Login is disabled on this VM and project-wide SSH keys are blocked. The operator's private key stays on the workstation. [Google Cloud SSH key metadata](https://docs.cloud.google.com/compute/docs/connect/add-ssh-keys)

Download the reviewed commit's deployment files on the workstation and upload only that directory. Run the following from the reviewed source checkout, substituting the SHA reported by CI.

```bash
SHA=REPLACE_WITH_SUCCESSFUL_DEV_COMMIT_SHA
bundle=$(mktemp -d)
git -c core.autocrlf=false archive "$SHA" deploy/dev | tar -x -C "$bundle"
SSH_KEY="$HOME/.ssh/google_compute_engine"
scp -i "$SSH_KEY" -r "$bundle/deploy/dev" sunil@34.27.34.37:~/caldiy-dev-bundle
ssh -i "$SSH_KEY" sunil@34.27.34.37
```

On the development VM:

```bash
sudo apt-get update
sudo apt-get install -y docker.io docker-compose-v2 docker-buildx caddy curl openssl git openssh-client
sudo systemctl enable --now docker
sudo docker compose version
sudo install -d -m 0755 /opt/caldiy-dev
sudo install -d -m 0700 /etc/caldiy-dev
sudo install -m 0644 ~/caldiy-dev-bundle/compose.dev.yml /opt/caldiy-dev/compose.dev.yml
sudo install -m 0755 ~/caldiy-dev-bundle/deploy.sh /opt/caldiy-dev/deploy.sh
sudo install -m 0755 ~/caldiy-dev-bundle/build-source.sh /opt/caldiy-dev/build-source.sh
for name in compose database web api; do
  sudo test -e "/etc/caldiy-dev/$name.env" ||
    sudo install -m 0600 "$HOME/caldiy-dev-bundle/$name.env.example" "/etc/caldiy-dev/$name.env"
done
sudoedit /etc/caldiy-dev/{compose,database,web,api}.env
```

- In `compose.env`, use `DEV_IMAGE_PREFIX=ghcr.io/OWNER/REPO/caldiy-dev` in lowercase and match `DEV_WEB_ORIGIN` to the GitHub Actions variable.
- In `database.env`, generate the URI-safe password with `openssl rand -hex 32`. Keep it stable for the lifetime of the existing database role unless deliberately rotating the password in PostgreSQL. Compose constructs all web, migration and API read/write URLs from this one value and the internal `database:5432/caldiy_dev` endpoint. It clears the optional insights and SAML connections.
- In `web.env` and `api.env`, generate a new auth secret and JWT secret with `openssl rand -base64 32` and new encryption keys with `openssl rand -base64 24`. Share the web auth and encryption values with API v2 within development. Generate independent cron keys with `openssl rand -hex 32`. Use separate dev secrets for any enabled integrations.
- API v2 requires Stripe configuration at startup. Use a test-mode Stripe key and a dev-only webhook secret. The API's typed environment reader does not coerce the string `false` to a Boolean. Use test accounts and test credentials as the payment boundary. Use SMTP capture or a test-only sender for mail. Keep production provider tenants, OAuth registrations, webhooks, credentials, storage, and data out of these files. Redis uses its own internal service and configuration embedded in Compose.
- If the GHCR packages are private, sign in from the VM with a read-only GHCR package token. Enter the token without echoing it or passing it on the command line.

```bash
read -rsp 'GHCR read-only token: ' token; printf '\n'
printf '%s' "$token" | sudo -H docker login ghcr.io -u YOUR_GITHUB_USER --password-stdin
unset token
```

## 4. Deploy and enable the development hostname

```bash
sudo /opt/caldiy-dev/deploy.sh pandora-gpu REPLACE_WITH_SUCCESSFUL_DEV_COMMIT_SHA
curl --fail http://127.0.0.1:18080/health
curl --fail -I http://127.0.0.1:13000/auth/login
```

The dedicated image bypasses the stock web startup script, which attempts migrations and app-store seeding on every start and can continue on failure. The deploy script gates rollout on `prisma migrate deploy`. If testing App Store metadata or a provider that requires seeding, run the optional seed after migrations using development-only provider values. Core setup uses the first-admin wizard. The following queries are scoped to the reviewed release and namespace.

```bash
SHA=REPLACE_WITH_SUCCESSFUL_DEV_COMMIT_SHA
dc() {
  sudo env DEV_COMMIT="$SHA" docker --context default compose -p caldiy-dev \
    --project-directory /opt/caldiy-dev -f /opt/caldiy-dev/compose.dev.yml \
    --env-file /etc/caldiy-dev/compose.env --env-file /etc/caldiy-dev/database.env "$@"
}
dc run --rm --no-deps migrate yarn workspace @calcom/prisma prisma migrate status
dc exec -T database psql -U caldiy_dev_user -d caldiy_dev -Atqc 'SELECT current_database(), current_user'
dc exec -T redis redis-cli ping
# Optional app metadata seed
dc run --rm --no-deps --entrypoint yarn web workspace @calcom/prisma seed-app-store
```

Create only the development hostname's A record at the DNS provider, pointing to `DEV_IP`. On the VM edit a copy of the [Caddy template](deploy/dev/Caddyfile). Set the same hostname and replace the documentation CIDR with the authorized developer public IP range. The allowlist applies to app and API requests while Caddy handles certificate issuance on 80/443. Keep it during first-admin setup. A direct reverse proxy preserves both API prefixes and forwards the original host and scheme. Only allow additional callback traffic as required for a dev integration. [Caddy automatic HTTPS](https://caddyserver.com/docs/automatic-https)

```bash
cp ~/caldiy-dev-bundle/Caddyfile ~/Caddyfile.caldiy-dev
editor ~/Caddyfile.caldiy-dev
sudo caddy validate --config "$HOME/Caddyfile.caldiy-dev" --adapter caddyfile
sudo install -b -m 0644 ~/Caddyfile.caldiy-dev /etc/caddy/Caddyfile
sudo systemctl reload caddy
```

From an authorized client, check the certificate and auth redirects, finish first-admin setup, and test a synthetic booking and API authentication. Verify requests from outside the allowlist are denied and that backends, PostgreSQL, Redis, and Studio are unavailable on the public IP.

The stock Vercel/GitHub cron configuration does not install jobs on this VM. For queue-dependent workflows, use a dev host timer that calls the local web service's `/api/tasks/cron` and `/api/tasks/cleanup` with its dev `CRON_SECRET` as a Bearer token. Enable only jobs under test and check each legacy route's method and `CRON_API_KEY` handling. Trigger.dev stays disabled in this configuration. Keep mail, SMS, webhook and billing effects in test systems.

## 5. Enable deployment on published `dev` revisions

The updater can read an anonymously accessible GitHub repository over HTTPS. With `DEV_BUILD_ON_VM=1` in `compose.env`, it builds a commit on the dev VM if its GHCR images cannot be pulled. This supports a public repository with private GHCR packages. The first manual rollout can also select already built images by invoking the deploy script with an explicit SHA and `--local-images`.

For a private repository, create a dedicated SSH key on the development VM and register **only its public key** as a read-only repository deploy key. Copy the official `github.com ssh-ed25519` public host entry into `/etc/caldiy-dev/github-known-hosts`. Configure a root-only GHCR pull credential when the packages are private. Use the regular GHCR path for private repositories. [GitHub deploy keys](https://docs.github.com/en/authentication/connecting-to-github-with-ssh/managing-deploy-keys) · [GitHub published SSH host keys](https://docs.github.com/en/authentication/keeping-your-account-and-data-secure/githubs-ssh-key-fingerprints)

```bash
sudo test -e /etc/caldiy-dev/github-deploy-key ||
  sudo ssh-keygen -t ed25519 -N '' -C caldiy-dev-read-only -f /etc/caldiy-dev/github-deploy-key
sudo cat /etc/caldiy-dev/github-deploy-key.pub
sudoedit /etc/caldiy-dev/github-known-hosts
sudo install -m 0644 ~/caldiy-dev-bundle/caldiy-dev-update.{service,timer} /etc/systemd/system/
sudo systemd-analyze verify /etc/systemd/system/caldiy-dev-update.{service,timer}
sudo systemctl daemon-reload
sudo systemctl enable --now caldiy-dev-update.timer
sudo journalctl -u caldiy-dev-update.service -n 50 --no-pager
```

The timer checks every three minutes after the previous run ends. An unchanged last successful SHA is skipped. If images are still unpublished, the updater builds on the VM when that option is enabled, or retries at the next interval. Changes to the Compose file, Caddyfile, scripts, or systemd units still require reviewed installation of the relevant host files. Before enabling the timer, choose how to back up the dev database for schema changes, and pause automatic deployment for migrations that require coordinated recovery.

## 6. Update, verify, and recover

Push reviewed changes to `dev` and wait for both images to publish. To deploy manually, run `sudo /opt/caldiy-dev/deploy.sh pandora-gpu --latest` or pass the tested SHA. Back up the development database before schema changes and test restores into a separate development database. The migrator exits on failure and the script stops before updating the app images. The successful and previous SHA are recorded, one per line, in `/var/lib/caldiy-dev/releases`. To roll back, pause the timer, let any active deploy finish, confirm the older app supports the current schema, and explicitly redeploy the prior approved SHA. If the schema is incompatible, plan a dev-only restore before attempting the image rollback. Keep the timer paused until remote `dev` points at a release you intend to run again.

The pinned supporting images use [PostgreSQL 18](https://github.com/docker-library/official-images/blob/master/library/postgres), [Redis 7.4](https://github.com/docker-library/official-images/blob/master/library/redis), and [Node.js 22](https://github.com/docker-library/official-images/blob/master/library/node). The repository also uses PostgreSQL 18 in migration CI and Node.js 22 in the original Docker builds.

## Validation status

Before relying on the VM, verify the CI smoke test, deployed SHA, live migrations and data connections, trusted HTTPS, and browser authentication. Store the audit report separately if it lists other infrastructure in the project.
