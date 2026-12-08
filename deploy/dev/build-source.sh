#!/usr/bin/env bash
set -euo pipefail
umask 077

if [[ $# != 4 || $EUID != 0 || ! $1 =~ ^[a-z0-9._-]+/[a-z0-9._-]+$ ||
      ! $2 =~ ^[a-f0-9]{40}$ || ! $3 =~ ^https://dev\.[a-z0-9.-]+$ ||
      $4 != "ghcr.io/$1/caldiy-dev" ]]; then
  echo 'Expected a repository, full commit SHA, dev origin and matching image prefix.' >&2
  exit 2
fi

metadata() {
  curl -fsS --max-time 5 --noproxy '*' -H 'Metadata-Flavor: Google' \
    "http://169.254.169.254/computeMetadata/v1/$1"
}
if [[ "$(metadata project/project-id)" != pandora-gpu ||
      "$(metadata instance/name)" != caldiy-dev ||
      "$(metadata instance/attributes/caldiy-dev)" != enabled ]]; then
  echo 'Source builds require the opted-in caldiy-dev Compute Engine VM.' >&2
  exit 1
fi

repo=$1
sha=$2
origin=$3
prefix=$4
install -d -m 0700 /var/lib/caldiy-dev
work=$(mktemp -d /var/lib/caldiy-dev/build.XXXXXX)
build_db="caldiy-dev-build-db-${sha:0:12}"
container_id=
cleanup() {
  if [[ -n $container_id ]]; then
    docker --context default stop "$container_id" >/dev/null || true
  fi
  rm -rf -- "$work"
}
trap cleanup EXIT

git -C "$work" init --quiet source
env -i PATH="$PATH" HOME=/root GIT_CONFIG_NOSYSTEM=1 GIT_CONFIG_GLOBAL=/dev/null \
  GIT_TERMINAL_PROMPT=0 git -C "$work/source" fetch --quiet --depth 1 "https://github.com/$repo.git" "$sha"
[[ $(git -C "$work/source" rev-parse FETCH_HEAD) == "$sha" ]]
mkdir "$work/context"
git -C "$work/source" archive "$sha" -- . ':(exclude,glob)**/.env*' ':(exclude,glob)**/*.env' |
  tar -x -C "$work/context"

docker_cmd=(docker --context default)
container_id=$("${docker_cmd[@]}" run -d --rm --name "$build_db" --network host \
  --tmpfs /var/lib/postgresql:rw,size=1g \
  -e POSTGRES_USER=caldiy_build -e POSTGRES_DB=caldiy_build -e POSTGRES_HOST_AUTH_METHOD=trust \
  postgres:18.7-bookworm -c listen_addresses=127.0.0.1)
for ((attempt=0; attempt<60; attempt++)); do
  if "${docker_cmd[@]}" exec "$container_id" pg_isready -q -h 127.0.0.1 -U caldiy_build -d caldiy_build; then
    break
  fi
  sleep 2
done
"${docker_cmd[@]}" exec "$container_id" pg_isready -h 127.0.0.1 -U caldiy_build -d caldiy_build

cd "$work/context"
export NEXTAUTH_BUILD_SECRET="$(openssl rand -base64 32)"
export ENCRYPTION_BUILD_KEY="$(openssl rand -base64 24)"
"${docker_cmd[@]}" build --network host --progress plain --file deploy/dev/Dockerfile.dev --target web \
  --build-arg "DEV_WEB_ORIGIN=$origin" --label "org.opencontainers.image.revision=$sha" \
  --secret id=nextauth_secret,env=NEXTAUTH_BUILD_SECRET --secret id=encryption_key,env=ENCRYPTION_BUILD_KEY \
  --tag "$prefix-web:$sha" .
"${docker_cmd[@]}" build --network host --progress plain --file deploy/dev/Dockerfile.dev --target api \
  --label "org.opencontainers.image.revision=$sha" --tag "$prefix-api:$sha" .
"${docker_cmd[@]}" build --progress plain \
  --label "org.opencontainers.image.revision=$sha" \
  --tag "$prefix-transcription-worker:$sha" services/transcription-worker
