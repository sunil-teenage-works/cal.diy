#!/usr/bin/env bash
set -euo pipefail

if [[ $# -lt 2 || $# -gt 3 || $EUID != 0 || $1 != pandora-gpu ||
      ( $2 != --latest && ! $2 =~ ^[0-9a-f]{40}$ ) ||
      ( $# == 3 && ( $3 != --local-images || $2 == --latest ) ) ]]; then
  echo 'Usage: sudo /opt/caldiy-dev/deploy.sh pandora-gpu FULL_COMMIT_SHA [--local-images] | --latest' >&2
  exit 2
fi

metadata() {
  curl --fail --silent --show-error --max-time 5 --noproxy '*' \
    --header 'Metadata-Flavor: Google' "http://169.254.169.254/computeMetadata/v1/$1"
}
if [[ "$(metadata project/project-id)" != "$1" ||
      "$(metadata instance/name)" != caldiy-dev ||
      "$(metadata instance/attributes/caldiy-dev)" != enabled ]]; then
  echo 'Deployment requires the opted-in caldiy-dev Compute Engine VM.' >&2
  exit 1
fi

exec 9>/run/lock/caldiy-dev-deploy.lock
flock -n 9
umask 077

config=/etc/caldiy-dev
read_setting() {
  sed -n "s/^$1=//p" "$config/$2"
}
password=$(read_setting POSTGRES_PASSWORD database.env)
prefix=$(read_setting DEV_IMAGE_PREFIX compose.env)
origin=$(read_setting DEV_WEB_ORIGIN compose.env)
if [[ ! $password =~ ^[a-f0-9]{64}$ ||
      ! $prefix =~ ^ghcr\.io/[a-z0-9._-]+/[a-z0-9._-]+/caldiy-dev$ ||
      ! $origin =~ ^https://dev\.[a-z0-9.-]+$ ]]; then
  echo 'Check the development-only database password, GHCR prefix, and HTTPS origin.' >&2
  exit 1
fi

state=/var/lib/caldiy-dev
release=$2
repository=${prefix#ghcr.io/}
repository=${repository%/caldiy-dev}
deployed=()
if [[ -r $state/releases ]]; then
  mapfile -t deployed < "$state/releases"
fi

if [[ $release == --latest ]]; then
  git_env=(env -i PATH="$PATH" HOME=/root GIT_CONFIG_NOSYSTEM=1 GIT_CONFIG_GLOBAL=/dev/null GIT_TERMINAL_PROMPT=0)
  if [[ -r $config/github-deploy-key ]]; then
    ref=$("${git_env[@]}" \
      GIT_SSH_COMMAND='ssh -F /dev/null -o BatchMode=yes -o IdentitiesOnly=yes -o StrictHostKeyChecking=yes -o ConnectTimeout=10 -o UserKnownHostsFile=/etc/caldiy-dev/github-known-hosts -i /etc/caldiy-dev/github-deploy-key' \
      timeout 45s git -C /opt/caldiy-dev ls-remote --exit-code "git@github.com:$repository.git" refs/heads/dev)
  else
    ref=$("${git_env[@]}" timeout 45s git -C /opt/caldiy-dev ls-remote --exit-code "https://github.com/$repository.git" refs/heads/dev)
  fi
  release=${ref%%$'\t'*}
  if [[ ! $release =~ ^[0-9a-f]{40}$ || $ref != "$release"$'\t'refs/heads/dev ]]; then
    echo 'Could not resolve the exact development ref.' >&2
    exit 1
  fi
  if [[ $release == "${deployed[0]:-}" ]]; then
    exit 0
  fi
fi

if grep -q 'REPLACE_WITH' "$config/web.env" "$config/api.env" ||
   [[ $(read_setting STRIPE_API_KEY api.env) != sk_test_* ||
      -z $(read_setting NEXTAUTH_SECRET web.env) ||
      -z $(read_setting CALENDSO_ENCRYPTION_KEY web.env) ||
      $(read_setting NEXTAUTH_SECRET web.env) != "$(read_setting NEXTAUTH_SECRET api.env)" ||
      $(read_setting CALENDSO_ENCRYPTION_KEY web.env) != "$(read_setting CALENDSO_ENCRYPTION_KEY api.env)" ]]; then
  echo 'Complete the development-only secrets and use a Stripe test-mode key.' >&2
  exit 1
fi

compose() {
  env -i PATH="$PATH" HOME=/root DEV_COMMIT="$release" \
    docker --context default compose --project-name caldiy-dev \
    --project-directory /opt/caldiy-dev --file /opt/caldiy-dev/compose.dev.yml \
    --env-file "$config/compose.env" --env-file "$config/database.env" "$@"
}

compose config --quiet
components=(web api)
if [[ -s $config/transcription-worker.env ]]; then
  components+=(transcription-worker)
fi
if [[ ${3:-} == --local-images ]]; then
  compose pull database redis
elif ! compose pull database redis web api; then
  if [[ $2 != --latest || $(read_setting DEV_BUILD_ON_VM compose.env) != 1 ]]; then
    exit 1
  fi
  if ! env -i PATH="$PATH" HOME=/root docker --context default image inspect \
       "$prefix-web:$release" "$prefix-api:$release" >/dev/null 2>&1; then
    /opt/caldiy-dev/build-source.sh "$repository" "$release" "$origin" "$prefix"
  fi
  compose pull database redis
fi
if [[ -s $config/transcription-worker.env ]] &&
   ! env -i PATH="$PATH" HOME=/root docker --context default image inspect "$prefix-transcription-worker:$release" >/dev/null 2>&1 &&
   ! compose pull transcription-worker; then
  env -i PATH="$PATH" HOME=/root docker --context default build \
    --label "org.opencontainers.image.revision=$release" \
    --tag "$prefix-transcription-worker:$release" \
    "https://github.com/$repository.git#$release:services/transcription-worker"
fi
for component in "${components[@]}"; do
  revision=$(env -i PATH="$PATH" HOME=/root docker --context default image inspect \
    --format '{{index .Config.Labels "org.opencontainers.image.revision"}}' "$prefix-$component:$release")
  if [[ $revision != "$release" ]]; then
    echo "The $component image does not identify the requested commit." >&2
    exit 1
  fi
done
if ! env -i PATH="$PATH" HOME=/root docker --context default image inspect \
     --format '{{range .Config.Env}}{{println .}}{{end}}' "$prefix-web:$release" |
     grep -Fxq "BUILT_NEXT_PUBLIC_WEBAPP_URL=$origin"; then
  echo 'The web image was built for a different origin.' >&2
  exit 1
fi
compose up -d --wait --wait-timeout 150 --pull never database redis
compose run --rm --no-deps --pull never migrate
compose up -d --wait --wait-timeout 240 --pull never "${components[@]}"
compose exec -T web node deploy/dev/check-connections.cjs web
compose exec -T api node deploy/dev/check-connections.cjs api
compose ps

install -d -m 0700 "$state"
previous=${deployed[0]:-}
if [[ $previous == "$release" ]]; then
  previous=${deployed[1]:-}
fi
record=$(mktemp "$state/releases.XXXXXX")
trap 'rm -f -- "$record"' EXIT
printf '%s\n%s\n' "$release" "$previous" > "$record"
mv -T -- "$record" "$state/releases"
echo "Development release $release passed health and data connection checks."
