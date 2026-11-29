import type { ProxyRow, ReputationSource, Subscription } from "../../raccoon/plugins/proxy-pool/model";
import { EMPTY_QUERY, PROXY_PLUGIN_ID, deriveFacets, exitScore } from "../../raccoon/plugins/proxy-pool/model";
import type { Handler } from "./handlers";

const methods = [
  "proxy.list", "proxy.get", "proxy.create", "proxy.update", "proxy.delete", "proxy.check", "proxy.import",
  "proxy.facets",
  "proxy.groups.list", "proxy.groups.create", "proxy.config.get", "proxy.config.set", "proxy.exportUrls",
  "proxy.subscriptions.list", "proxy.subscriptions.create", "proxy.subscriptions.delete",
  "proxy.subscriptions.preview", "proxy.subscriptions.export", "proxy.subscriptions.append",
];
const rows: ProxyRow[] = [
  { name: "US · Listing 01", host: "us.proxy.example.com", port: 10001, username: "studio-session-listing-01" },
  { name: "DE · Research", host: "de.proxy.example.com", port: 10002, username: "studio-session-research" },
  { name: "UK · Account 02", host: "uk.proxy.example.com", port: 10003, username: "studio-session-account-02" },
  { name: "FR · Archive", host: "fr.proxy.example.com", port: 10004, username: "" },
  { name: "US · Listing 03", host: "us.proxy.example.com", port: 10005, username: "studio-session-listing-03" },
].map((row, index) => ({
  ...row, id: String(index + 1), groupId: index === 3 ? null : "1", schemes: index === 1 ? ["socks5", "socks5h"] : ["http"],
  enabled: index !== 3, udp: true, hasPassword: index !== 3, password: index === 3 ? null : `preview-pass-${index + 1}`,
  checkStatus: index === 2 ? "failed" : index === 3 ? "unknown" : "ok", checkedScheme: index === 1 ? "socks5" : "http",
  checkedAt: index === 3 ? null : "2026-11-18T10:30:00Z", exitIp: index === 3 ? null : `203.0.113.${14 + index}`,
  exitIpCheckedAt: index === 3 ? null : index === 2 ? "2026-11-17T10:30:00Z" : "2026-11-18T10:30:00Z",
  previousExitIp: null, previousExitIpCheckedAt: null, exitIpChanged: false,
  geo: {
    status: "ok",
    country: ["美国", "德国", "英国", "法国", "美国"][index],
    countryCode: ["US", "DE", "GB", "FR", "US"][index],
    region: null,
    city: ["Ashburn", "Berlin", "London", "Paris", "Ashburn"][index],
    postalCode: ["20149", "10115", "EC1A", "75001", "20149"][index],
    timezone: null,
    isp: ["Example ISP", "Berlin Fiber", "London Hosting", "Paris Telecom", "Example ISP"][index],
    error: null,
  },
  reputation: index === 3 ? null : {
    status: "ok", source: "proxycheck.io", confidence: 90, tor: false, compromised: false, scraper: false,
    residential: index === 1, broadcast: false,
    checkedAt: "2026-11-18T10:30:00Z", cached: false,
    risk: [4, 12, 78, 0, 8][index], proxy: true, vpn: index === 1, hosting: index === 2,
    networkType: index === 2 ? "Hosting" : "Residential", provider: ["Example ISP", "Berlin Fiber", "London Hosting", "Paris Telecom", "Example ISP"][index],
    asn: ["AS64500", "AS64501", "AS64502", "AS64503", "AS64500"][index], error: null,
  },
  latencyMs: index === 3 ? null : [184, 236, 8000, 0, 192][index], checkError: index === 2 ? "示例检测记录 · 连接超时" : null,
}));
const groups = [{ id: 1, name: "Vinted", createdAt: "2026-11-18T10:00:00Z" }];
const config: {
  defaultEndpointId: string | null;
  risk: { enabled: boolean; source: ReputationSource; cacheSeconds: number; hasApiKey: boolean };
} = {
  defaultEndpointId: "1",
  risk: { enabled: true, source: "proxycheck.io", cacheSeconds: 3600, hasApiKey: false },
};
const subscriptions: Subscription[] = [];
let nextId = 10;

const plugin = () => ({
  id: PROXY_PLUGIN_ID, name: "代理池", version: "1.3.0", apiVersion: 1, minCoreVersion: "0.1.35",
  capabilities: ["proxy.provider"], granted: ["proxy.provider"],
  permissions: { networkDomains: ["api64.ipify.org", "proxycheck.io", "my.ippure.com"], wantsBrowserAccess: false, storage: "private", secrets: [] },
  source: "preview", state: "running", enabled: true, methods, status: { preview: true },
  lastError: null, storageDurable: false, secretSlots: [], sourceDirectory: null,
  licenseRequired: true,
});
const market = () => ({ storeUrl: null, catalogUrl: null, lastCheckedAt: null, lastError: null, entries: [] });

function previewCall(input: Record<string, unknown>) {
  if (input.id !== PROXY_PLUGIN_ID || input.capability !== "proxy.provider") throw new Error("示例插件不存在");
  const payload = input.payload as Record<string, unknown>;
  switch (input.method) {
    case "proxy.list": {
      const query = { ...EMPTY_QUERY, ...payload };
      const filtered = rows.filter((row) => {
        const score = exitScore(row.reputation);
        return (!query.keyword || `${row.name} ${row.host}`.toLowerCase().includes(query.keyword.toLowerCase()))
          && (query.scheme === null || row.schemes.includes(query.scheme))
          && (query.enabled === null || row.enabled === query.enabled)
          && (query.ungrouped ? row.groupId === null : query.groupId === null || row.groupId === String(query.groupId))
          && (query.countryCode === null || row.geo?.countryCode === query.countryCode)
          && (query.city === null || row.geo?.city === query.city)
          && (query.postalCode === null || row.geo?.postalCode === query.postalCode)
          && (query.isp === null || (row.geo?.isp ?? row.reputation?.provider) === query.isp)
          && (query.asn === null || row.reputation?.asn === query.asn)
          && (query.networkType === null || row.reputation?.networkType === query.networkType)
          && (query.isProxy === null || row.reputation?.proxy === query.isProxy)
          && (query.isVpn === null || row.reputation?.vpn === query.isVpn)
          && (query.isHosting === null || row.reputation?.hosting === query.isHosting)
          && (query.isTor === null || row.reputation?.tor === query.isTor)
          && (query.scoreMin === null || score !== null && score >= query.scoreMin)
          && (query.scoreMax === null || score !== null && score <= query.scoreMax);
      });
      return { total: filtered.length, limit: query.limit, offset: query.offset, items: filtered.slice(query.offset, query.offset + query.limit) };
    }
    case "proxy.facets": return deriveFacets(rows);
    case "proxy.groups.list": return { items: groups };
    case "proxy.get": {
      const row = rows.find((item) => item.id === String(payload.id));
      if (!row) throw new Error("示例端点不存在");
      return row;
    }
    case "proxy.groups.create": {
      const group = { id: nextId++, name: String(payload.name), createdAt: new Date().toISOString() };
      groups.push(group);
      return group;
    }
    case "proxy.config.get": return config;
    case "proxy.config.set": {
      config.defaultEndpointId = payload.defaultEndpointId === null ? null : String(payload.defaultEndpointId);
      config.risk.enabled = Boolean(payload.riskEnabled);
      if (payload.riskSource === "proxycheck.io" || payload.riskSource === "ippure") {
        config.risk.source = payload.riskSource;
      }
      config.risk.cacheSeconds = Number(payload.riskCacheSeconds);
      if (payload.riskApiKey !== undefined) config.risk.hasApiKey = Boolean(payload.riskApiKey);
      return config;
    }
    case "proxy.create":
    case "proxy.update": {
      const existing = rows.find((row) => row.id === String(payload.id));
      if (input.method === "proxy.update" && !existing) throw new Error("示例端点不存在");
      const row: ProxyRow = {
        id: existing?.id ?? String(nextId++), name: String(payload.name), host: String(payload.host), port: Number(payload.port),
        username: String(payload.username), groupId: payload.groupId === null ? null : String(payload.groupId),
        schemes: payload.schemes as ProxyRow["schemes"], enabled: Boolean(payload.enabled), udp: Boolean(payload.udp),
        hasPassword: payload.password === undefined ? existing?.hasPassword ?? false : Boolean(payload.password),
        password: payload.password === undefined ? existing?.password ?? null : String(payload.password) || null,
        checkStatus: "unknown", checkedScheme: null, checkedAt: null, exitIp: null, previousExitIp: null,
        previousExitIpCheckedAt: null, exitIpChanged: false, geo: null, reputation: null, latencyMs: null, checkError: null,
      };
      if (existing) rows.splice(rows.indexOf(existing), 1, row); else rows.unshift(row);
      return row;
    }
    case "proxy.delete": {
      const ids = payload.ids as number[];
      const deleted = rows.filter((row) => ids.includes(Number(row.id))).length;
      for (let index = rows.length - 1; index >= 0; index--) if (ids.includes(Number(rows[index].id))) rows.splice(index, 1);
      return { deleted };
    }
    case "proxy.exportUrls": {
      const ids = payload.ids as number[];
      const selected = rows.filter((row) => ids.includes(Number(row.id)));
      return {
        urls: selected.map((row) => {
          const scheme = payload.preferredScheme ?? row.schemes[0]
          const auth = row.username || row.password
            ? `${encodeURIComponent(row.username)}:${encodeURIComponent(row.password ?? "")}@`
            : ""
          return `${scheme}://${auth}${row.host}:${row.port}`
        }),
        count: selected.length,
        requiresSecret: selected.some((row) => row.hasPassword),
      };
    }
    case "proxy.subscriptions.list": return { items: subscriptions };
    case "proxy.subscriptions.create": {
      const row: Subscription = {
        id: String(nextId++), name: String(payload.name), enabled: true, sourceMode: payload.sourceMode === "groups" ? "groups" : "selected",
        groupName: String(payload.groupName), includeDirect: Boolean(payload.includeDirect),
        preferredScheme: payload.preferredScheme as Subscription["preferredScheme"],
        memberCount: ((payload.sourceMode === "groups" ? payload.groupIds : payload.proxyIds) as number[]).length,
        createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
      };
      subscriptions.push(row);
      return row;
    }
    case "proxy.subscriptions.delete": {
      const index = subscriptions.findIndex((row) => row.id === String(payload.id));
      if (index < 0) throw new Error("示例订阅不存在");
      subscriptions.splice(index, 1);
      return { deleted: 1 };
    }
    case "proxy.subscriptions.preview": return { yaml: "# 网页预览示例\nproxies: []\n", nodeCount: 0, excludedCount: 0, redacted: true };
    default: throw { code: "UNAVAILABLE", message: "此操作需要原生插件进程，网页预览仅用于界面演示", retryable: false };
  }
}

export const proxyPoolPreviewHandlers: Record<string, Handler> = {
  plugin_catalog: () => [plugin()],
  plugin_license_status: () => ({ [PROXY_PLUGIN_ID]: { state: "active", expiresAt: null, deviceCode: "PREVIEW" } }),
  plugin_market_status: market,
  plugin_call: ({ input }) => previewCall(input as Record<string, unknown>),
};
