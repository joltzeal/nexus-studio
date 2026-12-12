export type Settings = {
  browser_path: string | null;
  theme: string;
  geo_checker?: string | null;
  screen_resolution_mode?: string | null;
  api_enabled?: boolean;
  api_port?: number;
  /** Profile's camera is ShardBrowser's rather than the machine's. */
  camera_enabled?: boolean;
  /** The profile's name in the address bar and the window title. */
  show_profile_name?: boolean;
  /** A password can be set on a profile (#127); off by default. Protected ones stay so when it goes off. */
  profile_passwords?: boolean;
  /** Hide to the tray on close instead of quitting. */
  minimize_to_tray?: boolean;
  /** Appended to every launch, one per line. Applied last, so a repeat wins. */
  extra_args?: string;
  /** Ask the Web Store about linked extensions every 5 h (on when absent). */
  ext_update_check?: boolean;
};

/** Where profiles, user-data, extensions and the trash live. */
export type DataRootInfo = {
  path: string;
  /** False while the data still sits in the config dir. */
  custom: boolean;
  migrating: boolean;
  defaultPath?: string;
  previousPath?: string;
};

/** Progress of a data-root move, as `data-migration` events carry it. */
export type MigrationProgress = {
  phase: "scan" | "copy" | "verify" | "cleanup" | "done";
  done: number;
  total: number;
  percent: number;
  current: string;
};

export type ApiInfo = {
  enabled: boolean;
  port: number;
  base_url: string;
  token: string;
};
