// The sync/team server as the release publishes it: the guide's commands name these.
export const TEAM_SERVER_IMAGE = "ghcr.io/raccoon/raccoon-sync-server:latest";
export const TEAM_SERVER_BINARY = "raccoon-sync-server";
export const TEAM_SERVER_PORT = 8787;
/** The container's name in the Docker command, which `docker logs` reads back. */
export const TEAM_SERVER_CONTAINER = "raccoon-sync";

/** A value as one shell word: single quotes, and a quote inside closed and reopened. */
const sh = (v: string) => `'${v.replace(/'/g, `'\\''`)}'`;
/** The same for PowerShell, which doubles a quote inside. */
const ps = (v: string) => `'${v.replace(/'/g, "''")}'`;

export function dockerCommand(name: string): string {
  const n = name.trim();
  return [
    `docker run -d --name ${TEAM_SERVER_CONTAINER} --restart unless-stopped -p ${TEAM_SERVER_PORT}:${TEAM_SERVER_PORT} -v raccoon-sync:/data`,
    n && `-e RACCOON_SYNC_NAME=${sh(n)}`,
    `-e RACCOON_SYNC_BIND=0.0.0.0:${TEAM_SERVER_PORT} -e RACCOON_SYNC_DATA_DIR=/data ${TEAM_SERVER_IMAGE}`,
  ].filter(Boolean).join(" ");
}

export const dockerLogsCommand = () => `docker logs ${TEAM_SERVER_CONTAINER}`;

/** The downloaded program, started from the folder it is in. */
export function binaryCommand(name: string, os: "unix" | "windows"): string {
  const n = name.trim();
  if (os === "windows") {
    return [
      n && `$env:RACCOON_SYNC_NAME=${ps(n)};`,
      `$env:RACCOON_SYNC_BIND='0.0.0.0:${TEAM_SERVER_PORT}'; $env:RACCOON_SYNC_DATA_DIR='.\\sync-data'; .\\${TEAM_SERVER_BINARY}.exe`,
    ].filter(Boolean).join(" ");
  }
  return [
    `chmod +x ./${TEAM_SERVER_BINARY} &&`,
    n && `RACCOON_SYNC_NAME=${sh(n)}`,
    `RACCOON_SYNC_BIND=0.0.0.0:${TEAM_SERVER_PORT} RACCOON_SYNC_DATA_DIR=./sync-data ./${TEAM_SERVER_BINARY}`,
  ].filter(Boolean).join(" ");
}
